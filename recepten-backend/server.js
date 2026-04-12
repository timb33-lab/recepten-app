const express = require('express');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');
const Anthropic = require('@anthropic-ai/sdk');
const fs = require('fs');

const app = express();
const upload = multer({ dest: 'uploads/' });

app.use(express.json());
app.use(express.static('public'));

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const ANTHROPIC_KEY = process.env.ANTHROPIC_KEY;

app.post('/upload', upload.single('foto'), async (req, res) => {
  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
    const anthropic = new Anthropic({ apiKey: ANTHROPIC_KEY });

    const imageData = fs.readFileSync(req.file.path);
    const base64 = imageData.toString('base64');
    const mediaType = req.file.mimetype;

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

    // Sla foto op
    let fotoUrl = null;
    try {
      const fotoNaam = `${Date.now()}.jpg`;
      const { data: uploadData, error: uploadError } = await supabase.storage
        .from('recepten-fotos')
        .upload(fotoNaam, imageData, { contentType: mediaType });
      if (!uploadError) {
        const { data: urlData } = supabase.storage.from('recepten-fotos').getPublicUrl(fotoNaam);
        fotoUrl = urlData?.publicUrl;
      }
    } catch(e) {
      console.log('Foto upload mislukt, doorgaan zonder foto:', e.message);
    }

    // Sla recept op
    const { data, error } = await supabase.from('recepten').insert([{
      naam: recept.naam,
      ingredienten: JSON.stringify(recept.ingredienten),
      stappen: JSON.stringify(recept.stappen),
      porties: recept.porties || null,
      bereidingstijd: recept.bereidingstijd || null,
      kooktijd: recept.kooktijd || null,
      keuken: recept.keuken || null,
      tags: recept.tags || [],
      foto_url: fotoUrl
    }]).select();

    fs.unlinkSync(req.file.path);

    if (error) throw new Error(error.message);

    res.json({ success: true, recept: data[0] });
  } catch (err) {
    console.error('Upload fout:', err);
    if (req.file) {
      try { fs.unlinkSync(req.file.path); } catch(e) {}
    }
    res.status(500).json({ error: err.message });
  }
});

app.get('/recepten', async (req, res) => {
  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
    const { data, error } = await supabase.from('recepten').select('*').order('aangemaakt_op', { ascending: false });
    if (error) throw new Error(error.message);
    res.json(data || []);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/recepten/:id', async (req, res) => {
  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
    const { error } = await supabase.from('recepten').delete().eq('id', req.params.id);
    if (error) throw new Error(error.message);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server draait op poort ${PORT}`));
