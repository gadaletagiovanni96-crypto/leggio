'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { MongoClient } = require('mongodb');

const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI || '';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Render sta dietro un proxy: serve per l'IP reale nel limite tentativi
app.use(express.json({ limit: '5mb' }));

const nm = (p) => path.join(__dirname, 'node_modules', p);
const longCache = { maxAge: '30d' };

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

// ---------------------------------------------------------------------------
// Database (opzionale): account utente e sincronizzazione dei dati
// ---------------------------------------------------------------------------
// Due tipi di dati sincronizzati: brani (songs) e librerie (libraries), separati per utente.
const FIELDS = {
  songs: ['id', 'title', 'artist', 'content', 'transpose', 'notation', 'accidentals',
    'fontSize', 'columns', 'fit', 'scrollSpeed', 'createdAt', 'updatedAt', 'deleted'],
  libraries: ['id', 'name', 'songIds', 'createdAt', 'updatedAt', 'deleted'],
};
const cols = {}; // songs, libraries, users, sessions

async function connectDb() {
  if (!MONGODB_URI) {
    console.log('MONGODB_URI non impostata: account e sincronizzazione disattivati (i dati restano sul dispositivo).');
    return;
  }
  try {
    const client = new MongoClient(MONGODB_URI);
    await client.connect();
    const db = client.db(process.env.MONGODB_DB || 'leggio');
    for (const kind of Object.keys(FIELDS)) {
      cols[kind] = db.collection(kind);
      await cols[kind].dropIndex('id_1').catch(() => {}); // indice della versione senza account
      await cols[kind].createIndex({ userId: 1, id: 1 }, { unique: true });
      await cols[kind].createIndex({ userId: 1, syncedAt: 1 });
    }
    cols.users = db.collection('users');
    await cols.users.createIndex({ email: 1 }, { unique: true });
    cols.sessions = db.collection('sessions');
    await cols.sessions.createIndex({ tokenHash: 1 }, { unique: true });
    await cols.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    console.log('MongoDB connesso: account e sincronizzazione attivi.');
  } catch (err) {
    console.error('Connessione a MongoDB fallita:', err.message);
  }
}

// ---------- password e sessioni ----------
const SESSION_DAYS = 365; // lunga: l'app si usa spesso offline e non deve "scadere" sul palco

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(`scrypt$${salt.toString('hex')}$${key.toString('hex')}`);
    });
  });
}

function verifyPassword(password, stored) {
  return new Promise((resolve) => {
    const [alg, saltHex, keyHex] = String(stored || '').split('$');
    if (alg !== 'scrypt' || !saltHex || !keyHex) return resolve(false);
    const expected = Buffer.from(keyHex, 'hex');
    crypto.scrypt(password, Buffer.from(saltHex, 'hex'), expected.length, (err, key) => {
      resolve(!err && crypto.timingSafeEqual(key, expected));
    });
  });
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await cols.sessions.insertOne({
    tokenHash: sha256(token), // nel database solo l'hash: un furto del DB non dà accesso
    userId,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5),
  });
  return token;
}

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name || '' });

// Limite ai tentativi (contro chi prova password a caso)
const attempts = new Map();
function tooManyAttempts(key, max = 10, windowMs = 15 * 60e3) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  attempts.set(key, list);
  if (attempts.size > 10000) attempts.clear();
  return list.length > max;
}

function requireDb(req, res, next) {
  if (!cols.users) return res.status(503).json({ error: 'accounts-disabled', message: 'Account non disponibili: il server non ha un database configurato.' });
  next();
}

async function requireUser(req, res, next) {
  try {
    const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
    if (!m) return res.status(401).json({ error: 'unauthorized', message: 'Accesso richiesto' });
    const session = await cols.sessions.findOne({ tokenHash: sha256(m[1]) });
    if (!session || session.expiresAt < new Date()) return res.status(401).json({ error: 'unauthorized', message: 'Sessione scaduta: accedi di nuovo' });
    const user = await cols.users.findOne({ id: session.userId });
    if (!user) return res.status(401).json({ error: 'unauthorized', message: 'Account non trovato' });
    req.user = user;
    req.tokenHash = session.tokenHash;
    next();
  } catch (e) { next(e); }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

app.get('/api/status', (req, res) => {
  res.json({ sync: !!cols.songs, accounts: !!cols.users });
});

app.post('/api/auth/register', requireDb, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const name = String(req.body.name || '').trim().slice(0, 80);
    if (tooManyAttempts('reg:' + req.ip, 20, 60 * 60e3)) return res.status(429).json({ message: 'Troppi tentativi, riprova più tardi.' });
    if (!EMAIL_RE.test(email) || email.length > 200) return res.status(400).json({ message: 'Indirizzo email non valido.' });
    if (password.length < 8) return res.status(400).json({ message: 'La password deve avere almeno 8 caratteri.' });
    if (password.length > 200) return res.status(400).json({ message: 'Password troppo lunga.' });
    const user = { id: crypto.randomUUID(), email, name, passwordHash: await hashPassword(password), createdAt: new Date() };
    try {
      await cols.users.insertOne(user);
    } catch (e) {
      if (e.code === 11000) return res.status(409).json({ message: 'Esiste già un account con questa email. Prova ad accedere.' });
      throw e;
    }
    res.status(201).json({ token: await createSession(user.id), user: publicUser(user) });
  } catch (e) { next(e); }
});

app.post('/api/auth/login', requireDb, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (tooManyAttempts('login:' + req.ip + ':' + email)) return res.status(429).json({ message: 'Troppi tentativi, riprova tra qualche minuto.' });
    const user = await cols.users.findOne({ email });
    // stessa risposta se l'email non esiste o la password è sbagliata
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return res.status(401).json({ message: 'Email o password non corretti.' });
    }
    res.json({ token: await createSession(user.id), user: publicUser(user) });
  } catch (e) { next(e); }
});

app.get('/api/auth/me', requireDb, requireUser, (req, res) => res.json({ user: publicUser(req.user) }));

app.post('/api/auth/logout', requireDb, requireUser, async (req, res, next) => {
  try {
    await cols.sessions.deleteOne({ tokenHash: req.tokenHash });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.post('/api/auth/password', requireDb, requireUser, async (req, res, next) => {
  try {
    const { oldPassword = '', newPassword = '' } = req.body || {};
    if (!(await verifyPassword(String(oldPassword), req.user.passwordHash))) return res.status(400).json({ message: 'La password attuale non è corretta.' });
    if (String(newPassword).length < 8) return res.status(400).json({ message: 'La nuova password deve avere almeno 8 caratteri.' });
    await cols.users.updateOne({ id: req.user.id }, { $set: { passwordHash: await hashPassword(String(newPassword)) } });
    // chiude le altre sessioni (es. un dispositivo perso)
    await cols.sessions.deleteMany({ userId: req.user.id, tokenHash: { $ne: req.tokenHash } });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---------- sincronizzazione ----------
function kindCol(req, res, next) {
  if (!FIELDS[req.params.kind]) return res.status(404).json({ error: 'not-found' });
  req.col = cols[req.params.kind];
  next();
}

function clean(kind, item) {
  const out = {};
  for (const f of FIELDS[kind]) if (item[f] !== undefined) out[f] = item[f];
  return out;
}

app.get('/api/sync/:kind', requireDb, requireUser, kindCol, async (req, res, next) => {
  try {
    const since = Number(req.query.since) || 0;
    const serverTime = Date.now();
    const items = await req.col
      .find({ userId: req.user.id, syncedAt: { $gt: since } }, { projection: { _id: 0, syncedAt: 0, userId: 0 } })
      .toArray();
    res.json({ serverTime, items });
  } catch (e) { next(e); }
});

app.put('/api/sync/:kind', requireDb, requireUser, kindCol, async (req, res, next) => {
  try {
    const items = Array.isArray(req.body && req.body.items) ? req.body.items.slice(0, 5000) : [];
    const userId = req.user.id;
    let written = 0;
    for (const raw of items) {
      if (!raw || typeof raw.id !== 'string' || typeof raw.updatedAt !== 'number') continue;
      const item = clean(req.params.kind, raw);
      // vince la modifica più recente
      const r = await req.col.updateOne(
        { userId, id: item.id, updatedAt: { $lt: item.updatedAt } },
        { $set: { ...item, userId, syncedAt: Date.now() } }
      );
      if (r.matchedCount === 0) {
        try {
          await req.col.insertOne({ ...item, userId, syncedAt: Date.now() });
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

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  res.status(500).json({ message: 'Errore del server' });
});

// Usato dai test per collegare collezioni finte
function useCollections(c) { Object.assign(cols, c); }

if (require.main === module) {
  connectDb().finally(() => {
    app.listen(PORT, () => console.log(`Leggio in ascolto su http://localhost:${PORT}`));
  });
}

module.exports = { app, useCollections };
