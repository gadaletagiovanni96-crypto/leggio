// Sincronizzazione opzionale con il server (MongoDB). Funziona "a pezzi":
// le modifiche restano sul dispositivo e vengono inviate quando c'è connessione.
import * as db from './db.js';

const KINDS = ['songs', 'libraries'];
let running = null;
let timer = null;
let state = { enabled: null, ok: null, message: '', last: 0 };
const listeners = new Set();

export function onSyncState(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); }
function setState(patch) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn(state);
}
export function getSyncState() { return state; }

function headers() {
  const h = { 'Content-Type': 'application/json' };
  const token = localStorage.getItem('syncToken');
  if (token) h['x-sync-token'] = token;
  return h;
}

export function syncSoon(delay = 2500) {
  clearTimeout(timer);
  timer = setTimeout(() => syncNow(), delay);
}

export async function syncNow() {
  if (running) return running;
  running = (async () => {
    if (!navigator.onLine) { setState({ ok: null, message: 'Offline: le modifiche verranno sincronizzate più tardi' }); return false; }
    try {
      const st = await fetch('/api/status', { cache: 'no-store' }).then((r) => r.json());
      if (!st.sync) { setState({ enabled: false, message: 'Sincronizzazione non configurata sul server' }); return false; }
      setState({ enabled: true, auth: st.auth });
      let changed = false;
      for (const kind of KINDS) {
        // 1) invia le modifiche locali
        const dirty = (await db.allRaw(kind)).filter((x) => x.dirty);
        if (dirty.length) {
          const items = dirty.map(({ dirty: _d, ...rest }) => rest);
          const r = await fetch(`/api/sync/${kind}`, { method: 'PUT', headers: headers(), body: JSON.stringify({ items }) });
          if (r.status === 401) throw new Error('Codice di sincronizzazione errato');
          if (!r.ok) throw new Error('Errore del server (' + r.status + ')');
          for (const sent of items) {
            const cur = await db.get(kind, sent.id);
            if (cur && cur.updatedAt === sent.updatedAt) await db.putRaw(kind, { ...cur, dirty: 0 });
          }
        }
        // 2) ricevi le modifiche dagli altri dispositivi
        const since = (await db.kvGet('since_' + kind)) || 0;
        const r = await fetch(`/api/sync/${kind}?since=${since}`, { headers: headers(), cache: 'no-store' });
        if (r.status === 401) throw new Error('Codice di sincronizzazione errato');
        if (!r.ok) throw new Error('Errore del server (' + r.status + ')');
        const { serverTime, items } = await r.json();
        for (const remote of items) {
          const local = await db.get(kind, remote.id);
          if (!local || remote.updatedAt > local.updatedAt) {
            await db.putRaw(kind, { ...remote, dirty: 0 });
            changed = true;
          }
        }
        await db.kvSet('since_' + kind, serverTime);
      }
      setState({ ok: true, last: Date.now(), message: 'Sincronizzato' });
      if (changed) window.dispatchEvent(new CustomEvent('leggio:remote-change'));
      return true;
    } catch (e) {
      setState({ ok: false, message: e.message || 'Sincronizzazione non riuscita' });
      return false;
    }
  })().finally(() => { running = null; });
  return running;
}

export function startAutoSync() {
  db.onChange(() => syncSoon());
  window.addEventListener('online', () => syncSoon(500));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncSoon(800); });
  setInterval(() => { if (!document.hidden) syncNow(); }, 120000);
  syncSoon(1500);
}
