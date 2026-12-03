'use strict';
const path = require('path');
const express = require('express');
const { MongoClient } = require('mongodb');

const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI || '';
const SYNC_TOKEN = process.env.SYNC_TOKEN || '';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '5mb' }));

const nm = (p) => path.join(__dirname, 'node_modules', p);
const longCache = { maxAge: '30d', immutable: false };

// Librerie usate dal client, servite localmente (niente CDN => funziona offline)
app.use('/vendor/pdfjs', express.static(nm('pdfjs-dist/legacy/build'), longCache));
app.use('/vendor/pdfjs/cmaps', express.static(nm('pdfjs-dist/cmaps'), longCache));
app.use('/vendor/pdfjs/standard_fonts', express.static(nm('pdfjs-dist/standard_fonts'), longCache));
app.use('/vendor/tesseract', express.static(nm('tesseract.js/dist'), longCache));
app.use('/vendor/tesseract-core', express.static(nm('tesseract.js-core'), longCache));
app.use('/vendor/tessdata', express.static(nm('@tesseract.js-data/ita/4.0.0_best_int'), longCache));
app.use('/vendor/tessdata', express.static(nm('@tesseract.js-data/eng/4.0.0_best_int'), longCache));

// Il service worker non deve essere messo in cache dal browser
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));

// ---------- API di sincronizzazione (opzionale, richiede MongoDB) ----------
// Due tipi di dati: brani (songs) e librerie/raccolte di brani (libraries).
const FIELDS = {
  songs: ['id', 'title', 'artist', 'content', 'transpose', 'notation', 'accidentals',
    'fontSize', 'columns', 'scrollSpeed', 'createdAt', 'updatedAt', 'deleted'],
  libraries: ['id', 'name', 'songIds', 'createdAt', 'updatedAt', 'deleted'],
};
const cols = {};

async function connectDb() {
  if (!MONGODB_URI) {
    console.log('MONGODB_URI non impostata: sincronizzazione disattivata (i dati restano sul dispositivo).');
    return;
  }
  try {
    const client = new MongoClient(MONGODB_URI);
    await client.connect();
    const db = client.db(process.env.MONGODB_DB || 'leggio');
    for (const kind of Object.keys(FIELDS)) {
      cols[kind] = db.collection(kind);
      await cols[kind].createIndex({ id: 1 }, { unique: true });
      await cols[kind].createIndex({ syncedAt: 1 });
    }
    console.log('MongoDB connesso: sincronizzazione attiva.');
  } catch (err) {
    console.error('Connessione a MongoDB fallita:', err.message);
  }
}

function auth(req, res, next) {
  const col = cols[req.params.kind];
  if (!FIELDS[req.params.kind]) return res.status(404).json({ error: 'not-found' });
  if (!col) return res.status(503).json({ error: 'sync-disabled' });
  if (SYNC_TOKEN && req.get('x-sync-token') !== SYNC_TOKEN) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  req.col = col;
  next();
}

function clean(kind, item) {
  const out = {};
  for (const f of FIELDS[kind]) if (item[f] !== undefined) out[f] = item[f];
  return out;
}

app.get('/api/status', (req, res) => {
  res.json({ sync: !!cols.songs, auth: !!SYNC_TOKEN });
});

app.get('/api/sync/:kind', auth, async (req, res, next) => {
  try {
    const since = Number(req.query.since) || 0;
    const serverTime = Date.now();
    const items = await req.col
      .find({ syncedAt: { $gt: since } }, { projection: { _id: 0, syncedAt: 0 } })
      .toArray();
    res.json({ serverTime, items });
  } catch (e) { next(e); }
});

app.put('/api/sync/:kind', auth, async (req, res, next) => {
  try {
    const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
    let written = 0;
    for (const raw of items) {
      if (!raw || typeof raw.id !== 'string' || typeof raw.updatedAt !== 'number') continue;
      const item = clean(req.params.kind, raw);
      // vince la modifica più recente
      const r = await req.col.updateOne(
        { id: item.id, updatedAt: { $lt: item.updatedAt } },
        { $set: { ...item, syncedAt: Date.now() } }
      );
      if (r.matchedCount === 0) {
        try {
          await req.col.insertOne({ ...item, syncedAt: Date.now() });
          written++;
        } catch (e) {
          if (e.code !== 11000) throw e; // esiste già una versione più recente
        }
      } else written++;
    }
    res.json({ ok: true, written });
  } catch (e) { next(e); }
});

app.get('/healthz', (req, res) => res.send('ok'));

// Usato dai test per collegare collezioni finte
function useCollections(c) { Object.assign(cols, c); }

if (require.main === module) {
  connectDb().finally(() => {
    app.listen(PORT, () => console.log(`Leggio in ascolto su http://localhost:${PORT}`));
  });
}

module.exports = { app, useCollections };
