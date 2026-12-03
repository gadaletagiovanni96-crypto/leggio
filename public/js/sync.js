// Account e sincronizzazione. L'app funziona sempre sul dispositivo (anche senza rete
// e senza account); se si accede a un account, le modifiche vengono inviate al server
// appena c'è connessione e arrivano sugli altri dispositivi dello stesso account.
import * as db from './db.js';

const KINDS = ['songs', 'libraries'];
let running = null;
let timer = null;
let state = { available: null, ok: null, message: '', last: 0 };
const listeners = new Set();

export function onSyncState(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); }
function setState(patch) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn(state);
}
export function getSyncState() { return state; }

// ---------------------------------------------------------------- account
export function getUser() {
  try { return JSON.parse(localStorage.getItem('authUser') || 'null'); } catch { return null; }
}
const getToken = () => localStorage.getItem('authToken');

async function api(method, url, body, auth = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && getToken()) headers.Authorization = 'Bearer ' + getToken();
  let r;
  try {
    r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  } catch {
    throw new Error('Nessuna connessione al server. Riprova quando sei online.');
  }
  let data = {};
  try { data = await r.json(); } catch { /* risposta non JSON */ }
  if (!r.ok) {
    const err = new Error(data.message || (r.status === 503 ? 'Account non disponibili su questo server.' : 'Errore del server (' + r.status + ')'));
    err.status = r.status;
    throw err;
  }
  return data;
}

export async function serverStatus() {
  try {
    const st = await api('GET', '/api/status', null, false);
    setState({ available: !!st.accounts });
    return st;
  } catch {
    return null;
  }
}

/**
 * Accesso o registrazione. Se sul dispositivo ci sono brani di un ALTRO account,
 * restituisce { conflict: true, finish } e l'interfaccia chiede cosa fare.
 */
export async function authenticate(mode, { email, password, name }) {
  const data = await api('POST', mode === 'register' ? '/api/auth/register' : '/api/auth/login', { email, password, name }, false);
  const owner = await db.kvGet('owner');
  const localCount = (await db.all('songs')).length + (await db.all('libraries')).length;
  const finish = async (keepLocal) => {
    if (!keepLocal) for (const k of KINDS) await db.clear(k);
    // i brani già presenti sul dispositivo vengono aggiunti all'account
    for (const k of KINDS) { await db.markAllDirty(k); await db.kvSet('since_' + k, 0); }
    await db.kvSet('owner', data.user.id);
    localStorage.setItem('authToken', data.token);
    localStorage.setItem('authUser', JSON.stringify(data.user));
    setState({ ok: null, message: 'Accesso effettuato' });
    await syncNow();
    window.dispatchEvent(new CustomEvent('leggio:remote-change'));
    return data.user;
  };
  if (owner && owner !== data.user.id && localCount > 0) return { conflict: true, finish, user: data.user };
  return { user: await finish(true) };
}

/** Esce dall'account. keepLocal=false cancella anche i brani da questo dispositivo. */
export async function logout(keepLocal = true) {
  await syncNow(); // prima invia le ultime modifiche, se possibile
  if (!keepLocal) {
    const pending = [];
    for (const k of KINDS) pending.push(...(await db.allRaw(k)).filter((x) => x.dirty));
    if (pending.length) throw new Error('Alcune modifiche non sono ancora state salvate nell\'account. Riprova con la rete.');
  }
  try { if (navigator.onLine) await api('POST', '/api/auth/logout'); } catch { /* pazienza */ }
  localStorage.removeItem('authToken');
  localStorage.removeItem('authUser');
  if (!keepLocal) {
    for (const k of KINDS) await db.clear(k);
    await db.kvSet('owner', null);
  }
  setState({ ok: null, message: '' });
  window.dispatchEvent(new CustomEvent('leggio:remote-change'));
}

export function changePassword(oldPassword, newPassword) {
  return api('POST', '/api/auth/password', { oldPassword, newPassword });
}

// ---------------------------------------------------------------- sincronizzazione
export function syncSoon(delay = 2500) {
  clearTimeout(timer);
  timer = setTimeout(() => syncNow(), delay);
}

export async function syncNow() {
  if (running) return running;
  running = (async () => {
    if (!getToken()) return false;
    if (!navigator.onLine) { setState({ ok: null, message: 'Offline: le modifiche verranno sincronizzate appena torna la rete' }); return false; }
    try {
      let changed = false;
      for (const kind of KINDS) {
        // 1) invia le modifiche fatte su questo dispositivo
        const dirty = (await db.allRaw(kind)).filter((x) => x.dirty);
        for (let i = 0; i < dirty.length; i += 200) {
          const items = dirty.slice(i, i + 200).map(({ dirty: _d, ...rest }) => rest);
          await api('PUT', `/api/sync/${kind}`, { items });
          for (const sent of items) {
            const cur = await db.get(kind, sent.id);
            if (cur && cur.updatedAt === sent.updatedAt) await db.putRaw(kind, { ...cur, dirty: 0 });
          }
        }
        // 2) ricevi le modifiche fatte sugli altri dispositivi
        const since = (await db.kvGet('since_' + kind)) || 0;
        const { serverTime, items } = await api('GET', `/api/sync/${kind}?since=${since}`);
        for (const remote of items) {
          const local = await db.get(kind, remote.id);
          if (!local || remote.updatedAt > local.updatedAt) {
            await db.putRaw(kind, { ...remote, dirty: 0 });
            changed = true;
          }
        }
        await db.kvSet('since_' + kind, serverTime);
      }
      setState({ available: true, ok: true, last: Date.now(), message: 'Sincronizzato' });
      if (changed) window.dispatchEvent(new CustomEvent('leggio:remote-change'));
      return true;
    } catch (e) {
      if (e.status === 401) {
        // sessione non più valida (es. password cambiata da un altro dispositivo): i dati restano qui
        localStorage.removeItem('authToken');
        setState({ ok: false, message: 'Sessione scaduta: accedi di nuovo per sincronizzare' });
      } else {
        setState({ ok: false, message: e.message || 'Sincronizzazione non riuscita' });
      }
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
  serverStatus();
  syncSoon(1500);
}
