// Service worker: rende l'app utilizzabile completamente offline.
const VERSION = 'v3';
const SHELL_CACHE = 'leggio-shell-' + VERSION;
const VENDOR_CACHE = 'leggio-vendor-v1'; // librerie pesanti (OCR, PDF): restano tra un aggiornamento e l'altro

const SHELL = [
  '/',
  '/index.html',
  '/css/styles.css',
  '/js/app.js',
  '/js/chords.js',
  '/js/song.js',
  '/js/render.js',
  '/js/db.js',
  '/js/sync.js',
  '/js/importer.js',
  '/js/imaging.js',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

const VENDOR = [
  '/vendor/pdfjs/pdf.min.mjs',
  '/vendor/pdfjs/pdf.worker.min.mjs',
  '/vendor/tesseract/tesseract.min.js',
  '/vendor/tesseract/worker.min.js',
  '/vendor/tessdata/ita.traineddata.gz',
  '/vendor/tessdata/eng.traineddata.gz',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await shell.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));
    // librerie: best effort (se una fallisce l'app funziona comunque)
    const vendor = await caches.open(VENDOR_CACHE);
    await Promise.all(VENDOR.map(async (u) => {
      if (await vendor.match(u)) return;
      try {
        const r = await fetch(u);
        if (r.ok) await vendor.put(u, r);
      } catch { /* riproverà a runtime */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('leggio-shell-') && key !== SHELL_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

function timeout(ms) {
  return new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // sempre dalla rete

  // Librerie: prima la cache (sono grandi e non cambiano)
  if (url.pathname.startsWith('/vendor/')) {
    event.respondWith((async () => {
      const cache = await caches.open(VENDOR_CACHE);
      const hit = await cache.match(url.pathname);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(url.pathname, res.clone());
      return res;
    })());
    return;
  }

  // App: prima la rete (per avere gli aggiornamenti), se non c'è rete usa la cache
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const key = req.mode === 'navigate' ? '/index.html' : url.pathname;
    try {
      const res = await Promise.race([fetch(req), timeout(4000)]);
      if (res.ok) cache.put(key, res.clone());
      return res;
    } catch {
      const hit = await cache.match(key);
      if (hit) return hit;
      return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    }
  })());
});
