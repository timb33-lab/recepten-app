const express = require('express');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');
const Anthropic = require('@anthropic-ai/sdk');
const fs = require('fs');
const path = require('path');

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
          { type: 'text', text: `Lees dit recept uit. Vertaal alles naar het Nederlands als het niet al Nederlands is. Geef ALLEEN raw JSON terug, geen markdown, geen backticks. Converteer alle maten naar ml (1 dl = 100 ml, 1 el = 15 ml, 1 tl = 5 ml). Formaat: {"naam":"Naam recept","porties":4,"bereidingstijd":"15 min","kooktijd":"30 min","keuken":"Italiaans","ingredienten":[{"hoeveelheid":"200","eenheid":"ml","item":"room"}],"stappen":["Stap 1","Stap 2"],"tags":["vegetarisch"]}` }
        ]
      }]
    });

    const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const recept = JSON.parse(text.replace(/```json|```/g, '').trim());

    // Foto opslaan in Supabase Storage
    const fotoBuffer = imageData;
    const fotoNaam = `${Date.now()}.jpg`;
    const { data: uploadData } = await supabase.storage
      .from('recepten-fotos')
      .upload(fotoNaam, fotoBuffer, { contentType: mediaType });

    let fotoUrl = null;
    if (uploadData) {
      const { data: urlData } = supabase.storage.from('recepten-fotos').getPublicUrl(fotoNaam);
      fotoUrl = urlData?.publicUrl;
    }

    // Recept opslaan in database
    const { data, error } = await supabase.from('recepten').insert([{
      naam: recept.naam,
      ingredienten: JSON.stringify(recept.ingredienten),
      stappen: JSON.stringify(recept.stappen),
      porties: recept.porties,
      bereidingstijd: recept.bereidingstijd,
      kooktijd: recept.kooktijd,
      keuken: recept.keuken,
      tags: recept.tags,
      foto_url: fotoUrl
    }]).select();

    fs.unlinkSync(req.file.path);

    res.json({ success: true, recept: data[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/recepten', async (req, res) => {
  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
    const { data, error } = await supabase.from('recepten').select('*').order('aangemaakt_op', { ascending: false });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/recepten/:id', async (req, res) => {
  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
    await supabase.from('recepten').delete().eq('id', req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server draait op poort ${PORT}`));
