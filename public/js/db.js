// Archivio locale (IndexedDB): i brani restano sul dispositivo e funzionano offline.

const DB_NAME = 'leggio';
const DB_VERSION = 1;
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('libraries')) db.createObjectStore('libraries', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export async function all(store) {
  const items = (await tx(store, 'readonly', (s) => s.getAll())) || [];
  return items.filter((x) => !x.deleted);
}

export async function allRaw(store) {
  return (await tx(store, 'readonly', (s) => s.getAll())) || [];
}

export function get(store, id) {
  return tx(store, 'readonly', (s) => s.get(id));
}

/** Salva un elemento segnandolo come modificato (da sincronizzare). */
export async function save(store, item) {
  const now = Date.now();
  if (!item.id) item.id = uid();
  if (!item.createdAt) item.createdAt = now;
  item.updatedAt = Math.max(now, (item.updatedAt || 0) + 1);
  item.dirty = 1;
  await tx(store, 'readwrite', (s) => s.put(item));
  notifyChange();
  return item;
}

/** Salva un elemento arrivato dal server (senza marcarlo come modificato). */
export function putRaw(store, item) {
  return tx(store, 'readwrite', (s) => s.put(item));
}

export async function remove(store, id) {
  const item = await get(store, id);
  if (!item) return;
  item.deleted = true;
  await save(store, item);
}

export function kvGet(key) {
  return tx('kv', 'readonly', (s) => s.get(key));
}

export function kvSet(key, value) {
  return tx('kv', 'readwrite', (s) => s.put(value, key));
}

// Notifica di modifica (per avviare la sincronizzazione)
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); }
function notifyChange() { for (const fn of listeners) fn(); }

// Persistenza: chiede al browser di non cancellare i dati (importante su iPad/Safari)
export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
  } catch { /* ignora */ }
}

/** Svuota un archivio (usato all'uscita dall'account, se richiesto). */
export async function clear(store) {
  await tx(store, 'readwrite', (s) => s.clear());
  notifyChange();
}

/** Segna tutti gli elementi come da inviare (es. dopo l'accesso a un account). */
export async function markAllDirty(store) {
  const items = await allRaw(store);
  for (const it of items) await putRaw(store, { ...it, dirty: 1 });
}
