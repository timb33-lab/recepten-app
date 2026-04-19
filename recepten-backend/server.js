const express = require('express');
const multer = require('multer');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createClient } = require('@supabase/supabase-js');
const Anthropic = require('@anthropic-ai/sdk');
const fs = require('fs');

const app = express();

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
const ANTHROPIC_KEY = process.env.ANTHROPIC_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY || !SUPABASE_ANON_KEY || !ANTHROPIC_KEY) {
  console.error('Vereiste omgevingsvariabelen ontbreken: SUPABASE_URL, SUPABASE_KEY, SUPABASE_ANON_KEY, ANTHROPIC_KEY');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const anthropic = new Anthropic({ apiKey: ANTHROPIC_KEY });

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "https:"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      connectSrc: ["'self'", "https:"],
    },
  },
}));

app.use(express.json());

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Te veel upload-pogingen. Probeer het over 15 minuten opnieuw.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const TOEGESTANE_MIMETYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const upload = multer({
  dest: 'uploads/',
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (TOEGESTANE_MIMETYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Alleen afbeeldingen (JPEG, PNG, WebP, GIF) zijn toegestaan.'));
    }
  },
});

app.use(express.static('public'));

app.get('/api/config', (req, res) => {
  res.json({ supabaseUrl: SUPABASE_URL, supabaseAnonKey: SUPABASE_ANON_KEY });
});

async function requireAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Niet geautoriseerd.' });
  }
  const token = auth.slice(7);
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    return res.status(401).json({ error: 'Niet geautoriseerd.' });
  }
  next();
}

app.post('/upload', requireAuth, uploadLimiter, upload.single('foto'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Geen bestand ontvangen.' });
    }

    const mediaType = req.file.mimetype;
    if (!TOEGESTANE_MIMETYPES.has(mediaType)) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'Ongeldig bestandstype.' });
    }

    const imageData = fs.readFileSync(req.file.path);
    const base64 = imageData.toString('base64');

    const response = await anthropic.messages.create({
      model: 'claude-opus-4-6',
      max_tokens: 2000,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 }},
          { type: 'text', text: `Lees dit recept uit. Vertaal alles naar het Nederlands. Geef ALLEEN raw JSON terug, geen markdown, geen backticks, geen uitleg. Converteer maten naar ml (1 dl = 100 ml, 1 el = 15 ml, 1 tl = 5 ml). Exact dit formaat: {"naam":"Naam recept","porties":4,"bereidingstijd":"15 min","kooktijd":"30 min","keuken":"Italiaans","ingredienten":[{"hoeveelheid":"200","eenheid":"ml","item":"room"}],"stappen":["Stap 1","Stap 2"],"tags":["vegetarisch"]}` }
        ]
      }]
    });

    const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const clean = text.replace(/```json|```/g, '').trim();
    const recept = JSON.parse(clean);

    const naam = String(recept.naam || '').slice(0, 200);
    const keuken = String(recept.keuken || '').slice(0, 100);
    const bereidingstijd = String(recept.bereidingstijd || '').slice(0, 50);
    const kooktijd = String(recept.kooktijd || '').slice(0, 50);
    const porties = Number.isInteger(recept.porties) ? recept.porties : null;
    const ingredienten = Array.isArray(recept.ingredienten) ? recept.ingredienten : [];
    const stappen = Array.isArray(recept.stappen) ? recept.stappen.map(s => String(s).slice(0, 1000)) : [];
    const tags = Array.isArray(recept.tags) ? recept.tags.map(t => String(t).slice(0, 50)) : [];

    let fotoUrl = null;
    try {
      const fotoNaam = `${Date.now()}.jpg`;
      const { error: uploadError } = await supabase.storage
        .from('recepten-fotos')
        .upload(fotoNaam, imageData, { contentType: mediaType });
      if (!uploadError) {
        const { data: urlData } = supabase.storage.from('recepten-fotos').getPublicUrl(fotoNaam);
        fotoUrl = urlData?.publicUrl || null;
      }
    } catch (e) {
      console.log('Foto upload mislukt, doorgaan zonder foto:', e.message);
    }

    const { data, error } = await supabase.from('recepten').insert([{
      naam,
      ingredienten: JSON.stringify(ingredienten),
      stappen: JSON.stringify(stappen),
      porties,
      bereidingstijd,
      kooktijd,
      keuken,
      tags,
      foto_url: fotoUrl
    }]).select();

    fs.unlinkSync(req.file.path);

    if (error) throw new Error(error.message);

    res.json({ success: true, recept: data[0] });
  } catch (err) {
    console.error('Upload fout:', err);
    if (req.file) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
    }
    const veiligeBoodschap = err.message?.includes('Ongeldig') || err.message?.includes('toegestaan') || err.message?.includes('ontvangen')
      ? err.message
      : 'Er is een fout opgetreden bij het verwerken van de upload.';
    res.status(500).json({ error: veiligeBoodschap });
  }
});

app.get('/recepten', requireAuth, async (req, res) => {
  try {
    const { data, error } = await supabase.from('recepten').select('*').order('aangemaakt_op', { ascending: false });
    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    console.error('Recepten ophalen fout:', err);
    res.status(500).json({ error: 'Kon recepten niet ophalen.' });
  }
});

app.delete('/recepten/:id', requireAuth, async (req, res) => {
  try {
    const id = req.params.id;
    if (!id || !/^[0-9a-f-]+$/i.test(id)) {
      return res.status(400).json({ error: 'Ongeldig ID.' });
    }
    const { error } = await supabase.from('recepten').delete().eq('id', id);
    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    console.error('Verwijderen fout:', err);
    res.status(500).json({ error: 'Kon recept niet verwijderen.' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server draait op poort ${PORT}`));
