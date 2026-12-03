import * as db from './db.js';
import { parseChordPro, serializeChordPro, toChordsOverLyrics, transposeLines, guessTitle, extractMeta } from './song.js';
import { parseChord, formatChord, detectKey, keyMajorOf, keyName, diatonicChords, transposeChordString } from './chords.js';
import { renderSongHtml, fixChordOverlaps } from './render.js';
import { importFiles, textToLines, warmUpOcr } from './importer.js';
import { loadBitmap, drawTransformed, suggestCrop } from './imaging.js';
import { startAutoSync, syncNow, onSyncState, getSyncState, getUser, serverStatus, authenticate, logout, changePassword } from './sync.js';

const app = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let cleanupView = null;
let draft = null; // brano importato in attesa di revisione

// ------------------------------------------------------------------ utilità UI
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

function modal(html, { onMount, dismissable = true } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  modalRoot.appendChild(back);
  const close = () => back.remove();
  if (dismissable) back.addEventListener('click', (e) => { if (e.target === back) close(); });
  if (onMount) onMount(back.firstElementChild, close);
  return close;
}

function confirmDialog(text, okLabel = 'Conferma', danger = false) {
  return new Promise((resolve) => {
    modal(`<h2>${esc(text)}</h2><div class="actions"><span class="spacer"></span>
      <button class="btn" data-a="no">Annulla</button>
      <button class="btn ${danger ? 'danger' : 'primary'}" data-a="ok">${esc(okLabel)}</button></div>`, {
      onMount(m, close) {
        m.addEventListener('click', (e) => {
          const a = e.target.closest('[data-a]');
          if (!a) return;
          close();
          resolve(a.dataset.a === 'ok');
        });
      },
    });
  });
}

function promptDialog(title, value = '', okLabel = 'OK') {
  return new Promise((resolve) => {
    modal(`<h2>${esc(title)}</h2><input class="search" style="margin:0" value="${esc(value)}">
      <div class="actions"><span class="spacer"></span><button class="btn" data-a="no">Annulla</button>
      <button class="btn primary" data-a="ok">${esc(okLabel)}</button></div>`, {
      onMount(m, close) {
        const input = $('input', m);
        setTimeout(() => input.focus(), 50);
        const done = (ok) => { close(); resolve(ok ? input.value.trim() : null); };
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); });
        m.addEventListener('click', (e) => {
          const a = e.target.closest('[data-a]');
          if (a) done(a.dataset.a === 'ok');
        });
      },
    });
  });
}

const byTitle = (a, b) => (a.title || '').localeCompare(b.title || '', 'it', { sensitivity: 'base' });

function songOpts(song, lines) {
  const key = detectKey(lines.flatMap((l) => l.chords.map((c) => c.chord)));
  const shift = song.transpose || 0;
  return {
    key,
    shift,
    notation: song.notation || localStorage.getItem('defaultNotation') || 'auto',
    accidentals: song.accidentals || 'auto',
    keyMajor: keyMajorOf(key, shift),
  };
}

// ------------------------------------------------------------------ router
const routes = [
  [/^#?\/?$/, () => viewHome('songs')],
  [/^#\/libraries$/, () => viewHome('libraries')],
  [/^#\/lib\/([^/]+)$/, (id) => viewLibrary(id)],
  [/^#\/song\/([^/?]+)(?:\?lib=([^&]+))?$/, (id, lib) => viewSong(id, lib)],
  [/^#\/edit\/([^/]+)$/, (id) => viewEditor(id)],
  [/^#\/new$/, () => viewEditor(null)],
  [/^#\/import$/, () => viewImport()],
];

async function route() {
  if (cleanupView) { cleanupView(); cleanupView = null; }
  modalRoot.innerHTML = '';
  const h = location.hash || '#/';
  for (const [re, fn] of routes) {
    const m = re.exec(h);
    if (m) {
      window.scrollTo(0, 0);
      await fn(...m.slice(1).map((x) => x && decodeURIComponent(x)));
      return;
    }
  }
  location.hash = '#/';
}
const go = (h) => { if (location.hash === h) route(); else location.hash = h; };

// ------------------------------------------------------------------ home
async function viewHome(tab) {
  const [songs, libs] = await Promise.all([db.all('songs'), db.all('libraries')]);
  songs.sort(byTitle);
  libs.sort((a, b) => a.name.localeCompare(b.name, 'it'));
  const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  app.innerHTML = `
    <header class="topbar">
      <h1>🎸 Leggio</h1>
      <span id="sync-ind" class="hint"></span>
      <button class="btn" id="b-account">${accountLabel()}</button>
      <button class="btn primary" id="b-import">＋ Nuovo brano</button>
      <button class="btn icon" id="b-settings" aria-label="Impostazioni">⚙︎</button>
    </header>
    <main>
      ${isIos && !standalone && !localStorage.getItem('hideInstall') ? `<div class="banner" id="install-banner">
        📲 Per usarla <b>senza internet</b>: tocca <b>Condividi</b> → <b>Aggiungi alla schermata Home</b> e apri Leggio da lì.
        <button class="btn ghost" id="hide-install" style="min-height:32px">Ok</button></div>` : ''}
      <div class="tabs">
        <button class="btn ${tab === 'songs' ? 'on' : ''}" data-tab="songs">Brani (${songs.length})</button>
        <button class="btn ${tab === 'libraries' ? 'on' : ''}" data-tab="libraries">Librerie (${libs.length})</button>
      </div>
      <div id="tab-body"></div>
    </main>`;

  $('#b-import').onclick = () => go('#/import');
  $('#b-settings').onclick = openSettings;
  $('#b-account').onclick = openAccount;
  const hide = $('#hide-install');
  if (hide) hide.onclick = () => { localStorage.setItem('hideInstall', '1'); $('#install-banner').remove(); };
  $$('[data-tab]').forEach((b) => (b.onclick = () => go(b.dataset.tab === 'songs' ? '#/' : '#/libraries')));
  const unsub = onSyncState(renderSyncIndicator);
  const onRemote = () => route();
  window.addEventListener('leggio:remote-change', onRemote);
  cleanupView = () => { unsub(); window.removeEventListener('leggio:remote-change', onRemote); };

  const body = $('#tab-body');
  if (tab === 'songs') {
    if (!songs.length) {
      body.innerHTML = `<div class="empty"><p>Nessun brano ancora.<br>Importa un PDF, scatta una foto degli accordi o scrivili a mano.</p>
        <button class="btn primary big" id="e-imp">＋ Aggiungi il primo brano</button></div>`;
      $('#e-imp').onclick = () => go('#/import');
      return;
    }
    body.innerHTML = `<input class="search" type="search" placeholder="Cerca titolo, autore o testo…" id="q" value="${esc(sessionStorage.getItem('q') || '')}">
      <ul class="list" id="song-list"></ul>`;
    const list = $('#song-list');
    const draw = () => {
      const q = $('#q').value.trim().toLowerCase();
      sessionStorage.setItem('q', $('#q').value);
      const f = q ? songs.filter((s) => `${s.title} ${s.artist} ${s.content}`.toLowerCase().includes(q)) : songs;
      list.innerHTML = f.map((s) => `<li class="item"><div class="main" data-open="${esc(s.id)}"><b>${esc(s.title || 'Senza titolo')}</b>
        <small>${esc(s.artist || '')}${s.transpose ? ` · ${s.transpose > 0 ? '+' : ''}${s.transpose} semitoni` : ''}</small></div>
        <button class="btn icon ghost" data-more="${esc(s.id)}" aria-label="Altre azioni">⋯</button></li>`).join('')
        || '<li class="empty">Nessun risultato</li>';
    };
    draw();
    $('#q').addEventListener('input', draw);
    list.addEventListener('click', (e) => {
      const o = e.target.closest('[data-open]');
      if (o) return go('#/song/' + encodeURIComponent(o.dataset.open));
      const m = e.target.closest('[data-more]');
      if (m) songMenu(songs.find((s) => s.id === m.dataset.more), () => route());
    });
  } else {
    body.innerHTML = `<div class="row" style="margin-bottom:12px"><span class="hint">Raggruppa i brani in raccolte (es. repertorio, scaletta del concerto, messa…)</span><span class="spacer"></span>
      <button class="btn primary" id="new-lib">＋ Nuova libreria</button></div>
      <ul class="list">${libs.map((l) => `<li class="item"><div class="main" data-lib="${esc(l.id)}"><b>📚 ${esc(l.name)}</b>
        <small>${(l.songIds || []).filter((id) => songs.some((s) => s.id === id)).length} brani</small></div></li>`).join('')}</ul>
      ${libs.length ? '' : '<div class="empty">Nessuna libreria. Creane una e aggiungici i tuoi brani.</div>'}`;
    $('#new-lib').onclick = async () => {
      const name = await promptDialog('Nome della nuova libreria', '', 'Crea');
      if (!name) return;
      const lib = await db.save('libraries', { name, songIds: [] });
      go('#/lib/' + lib.id);
    };
    body.addEventListener('click', (e) => {
      const o = e.target.closest('[data-lib]');
      if (o) go('#/lib/' + encodeURIComponent(o.dataset.lib));
    });
  }
}

function renderSyncIndicator(st) {
  const el = $('#sync-ind');
  if (!el) return;
  if (!getUser()) {
    el.innerHTML = navigator.onLine ? '' : '<span class="status-dot"></span>Offline';
    return;
  }
  const cls = st.ok === true ? 'ok' : st.ok === false ? 'err' : '';
  const label = !navigator.onLine ? 'Offline' : st.ok === false ? 'Sync: errore' : st.ok ? 'Sincronizzato' : '';
  el.innerHTML = label ? `<span class="status-dot ${cls}"></span>${label}` : '';
  el.title = st.message || '';
}

// ------------------------------------------------------------------ account
function accountLabel() {
  const u = getUser();
  return u ? `👤 ${esc(u.name || u.email.split('@')[0])}` : '👤 Accedi';
}

async function openAccount() {
  const u = getUser();
  if (u) return accountPanel(u);
  const st = (navigator.onLine && (await serverStatus())) || null;
  if (st && !st.accounts) {
    modal(`<h2>Account</h2><p>Gli account non sono attivi su questo server (manca il database).</p>
      <p class="hint">L'app funziona comunque: i brani restano salvati su questo dispositivo.</p>
      <div class="actions"><span class="spacer"></span><button class="btn primary" data-a="ok">Ok</button></div>`, {
      onMount(m, close) { m.addEventListener('click', (e) => { if (e.target.closest('[data-a]')) close(); }); },
    });
    return;
  }
  authDialog('login');
}

function authDialog(mode) {
  const reg = mode === 'register';
  modal(`<h2>${reg ? 'Crea un account' : 'Accedi'}</h2>
    <p class="hint">${reg
      ? 'Con un account ritrovi brani e librerie su tutti i tuoi dispositivi. I brani già presenti su questo iPad verranno aggiunti al nuovo account.'
      : 'Accedi per sincronizzare brani e librerie tra i tuoi dispositivi. Serve la rete solo per accedere: dopo, l\'app funziona anche offline.'}</p>
    <form id="auth-form" autocomplete="on">
      ${reg ? '<label class="field"><span>Nome (facoltativo)</span><input name="name" autocomplete="name"></label>' : ''}
      <label class="field"><span>Email</span><input name="email" type="email" required autocomplete="email" autocapitalize="off" inputmode="email"></label>
      <label class="field"><span>Password${reg ? ' (almeno 8 caratteri)' : ''}</span><input name="password" type="password" required minlength="${reg ? 8 : 1}" autocomplete="${reg ? 'new-password' : 'current-password'}"></label>
      ${reg ? '<label class="field"><span>Ripeti la password</span><input name="password2" type="password" required autocomplete="new-password"></label>' : ''}
      <p class="hint" id="auth-err" style="color:var(--danger);min-height:1.2em"></p>
      <div class="actions">
        <button type="button" class="btn ghost" data-a="switch">${reg ? 'Ho già un account' : 'Crea un account'}</button>
        <span class="spacer"></span>
        <button type="button" class="btn" data-a="no">Annulla</button>
        <button type="submit" class="btn primary">${reg ? 'Crea account' : 'Accedi'}</button>
      </div>
    </form>`, {
    onMount(m, close) {
      const form = $('#auth-form', m);
      const err = $('#auth-err', m);
      setTimeout(() => form.querySelector('input').focus(), 60);
      m.addEventListener('click', (e) => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        close();
        if (a.dataset.a === 'switch') authDialog(reg ? 'login' : 'register');
      });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(form));
        if (reg && f.password !== f.password2) { err.textContent = 'Le due password non coincidono.'; return; }
        if (!navigator.onLine) { err.textContent = 'Serve la connessione a internet per accedere.'; return; }
        const btn = form.querySelector('[type=submit]');
        btn.disabled = true;
        err.textContent = '';
        try {
          const res = await authenticate(reg ? 'register' : 'login', f);
          close();
          if (res.conflict) await resolveDeviceConflict(res);
          toast(reg ? 'Account creato: i brani verranno sincronizzati' : 'Accesso effettuato');
          route();
        } catch (ex) {
          err.textContent = ex.message;
          btn.disabled = false;
        }
      });
    },
  });
}

/** Su questo iPad ci sono brani di un altro account: tenerli o cancellarli? */
function resolveDeviceConflict(res) {
  return new Promise((resolve) => {
    modal(`<h2>Brani di un altro account</h2>
      <p>Su questo dispositivo ci sono brani salvati con un altro account. Cosa vuoi fare?</p>
      <div class="menu-list">
        <button class="btn" data-a="keep">➕ Aggiungili a ${esc(res.user.email)}</button>
        <button class="btn danger" data-a="drop">🗑 Toglili da questo dispositivo (restano nell'altro account)</button>
      </div>`, {
      dismissable: false,
      onMount(m, close) {
        m.addEventListener('click', async (e) => {
          const a = e.target.closest('[data-a]');
          if (!a) return;
          close();
          await res.finish(a.dataset.a === 'keep');
          resolve();
        });
      },
    });
  });
}

function accountPanel(u) {
  const st = getSyncState();
  modal(`<h2>👤 ${esc(u.name || 'Il tuo account')}</h2>
    <p style="margin-top:0">${esc(u.email)}</p>
    <p class="hint"><span class="status-dot ${st.ok === true ? 'ok' : st.ok === false ? 'err' : ''}"></span><span id="a-msg">${esc(st.message || (navigator.onLine ? '' : 'Offline: le modifiche verranno sincronizzate appena torna la rete'))}</span></p>
    <div class="menu-list">
      <button class="btn" data-a="sync">⟳ Sincronizza ora</button>
      <button class="btn" data-a="pwd">🔑 Cambia password</button>
      <button class="btn" data-a="out">↩︎ Esci dall'account</button>
    </div>
    <div class="actions"><span class="spacer"></span><button class="btn primary" data-a="close">Chiudi</button></div>`, {
    onMount(m, close) {
      m.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        if (a.dataset.a === 'close') return close();
        if (a.dataset.a === 'sync') {
          $('#a-msg', m).textContent = 'Sincronizzo…';
          await syncNow();
          $('#a-msg', m).textContent = getSyncState().message;
          return;
        }
        close();
        if (a.dataset.a === 'pwd') changePasswordDialog();
        if (a.dataset.a === 'out') logoutDialog();
      });
    },
  });
}

function changePasswordDialog() {
  modal(`<h2>Cambia password</h2>
    <form id="pwd-form">
      <label class="field"><span>Password attuale</span><input name="old" type="password" required autocomplete="current-password"></label>
      <label class="field"><span>Nuova password (almeno 8 caratteri)</span><input name="new" type="password" required minlength="8" autocomplete="new-password"></label>
      <p class="hint">Gli altri dispositivi dovranno accedere di nuovo (i brani su di essi non vengono persi).</p>
      <p class="hint" id="pwd-err" style="color:var(--danger)"></p>
      <div class="actions"><span class="spacer"></span><button type="button" class="btn" data-a="no">Annulla</button><button class="btn primary" type="submit">Salva</button></div>
    </form>`, {
    onMount(m, close) {
      $('[data-a=no]', m).onclick = close;
      $('#pwd-form', m).addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.target));
        try {
          await changePassword(f.old, f.new);
          close();
          toast('Password cambiata');
        } catch (ex) { $('#pwd-err', m).textContent = ex.message; }
      });
    },
  });
}

function logoutDialog() {
  modal(`<h2>Esci dall'account</h2>
    <p>I brani e le librerie restano salvati nel tuo account. Vuoi tenerli anche su questo dispositivo?</p>
    <div class="menu-list">
      <button class="btn" data-a="keep">Esci e tieni i brani su questo iPad</button>
      <button class="btn danger" data-a="drop">Esci e togli i brani da questo iPad</button>
    </div>
    <div class="actions"><span class="spacer"></span><button class="btn" data-a="no">Annulla</button></div>`, {
    onMount(m, close) {
      m.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        close();
        if (a.dataset.a === 'no') return;
        if (a.dataset.a === 'drop' && !navigator.onLine) {
          toast('Sei offline: le ultime modifiche potrebbero non essere ancora salvate nell\'account. Riprova con la rete.', 4000);
          return;
        }
        try {
          await logout(a.dataset.a === 'keep');
          toast('Sei uscito dall\'account');
        } catch (ex) { toast(ex.message, 4000); return; }
        route();
      });
    },
  });
}

async function songMenu(song, after) {
  modal(`<h2>${esc(song.title || 'Senza titolo')}</h2><div class="menu-list">
    <button class="btn" data-a="open">▶︎ Apri sul leggio</button>
    <button class="btn" data-a="edit">📝 Modifica testo e accordi</button>
    <button class="btn" data-a="lib">📚 Aggiungi a una libreria</button>
    <button class="btn" data-a="dup">⧉ Duplica</button>
    <button class="btn danger" data-a="del">🗑 Elimina brano</button></div>`, {
    onMount(m, close) {
      m.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        close();
        if (a.dataset.a === 'open') go('#/song/' + song.id);
        if (a.dataset.a === 'edit') go('#/edit/' + song.id);
        if (a.dataset.a === 'lib') addToLibraryDialog(song.id);
        if (a.dataset.a === 'dup') {
          const { id, createdAt, updatedAt, dirty, ...rest } = song;
          await db.save('songs', { ...rest, title: (song.title || '') + ' (copia)' });
          toast('Brano duplicato');
          after && after();
        }
        if (a.dataset.a === 'del') {
          if (await confirmDialog(`Eliminare "${song.title || 'Senza titolo'}"?`, 'Elimina', true)) {
            await db.remove('songs', song.id);
            toast('Brano eliminato');
            after && after();
          }
        }
      });
    },
  });
}

async function addToLibraryDialog(songId) {
  const libs = (await db.all('libraries')).sort((a, b) => a.name.localeCompare(b.name, 'it'));
  modal(`<h2>Aggiungi a libreria</h2>
    <div class="check-list">${libs.map((l) => `<label><input type="checkbox" value="${esc(l.id)}" ${(l.songIds || []).includes(songId) ? 'checked' : ''}> ${esc(l.name)}</label>`).join('') || '<p class="hint">Non hai ancora librerie.</p>'}</div>
    <div class="actions"><button class="btn" data-a="new">＋ Nuova libreria</button><span class="spacer"></span>
    <button class="btn primary" data-a="ok">Fatto</button></div>`, {
    onMount(m, close) {
      m.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        if (a.dataset.a === 'new') {
          close();
          const name = await promptDialog('Nome della nuova libreria', '', 'Crea');
          if (name) { await db.save('libraries', { name, songIds: [songId] }); toast(`Aggiunto a "${name}"`); }
          return;
        }
        for (const cb of $$('input[type=checkbox]', m)) {
          const lib = libs.find((l) => l.id === cb.value);
          const has = (lib.songIds || []).includes(songId);
          if (cb.checked && !has) await db.save('libraries', { ...lib, songIds: [...(lib.songIds || []), songId] });
          if (!cb.checked && has) await db.save('libraries', { ...lib, songIds: lib.songIds.filter((x) => x !== songId) });
        }
        close();
        toast('Librerie aggiornate');
      });
    },
  });
}

// ------------------------------------------------------------------ libreria
async function viewLibrary(id) {
  const lib = await db.get('libraries', id);
  if (!lib || lib.deleted) return go('#/libraries');
  const songs = await db.all('songs');
  const map = new Map(songs.map((s) => [s.id, s]));
  const ids = (lib.songIds || []).filter((x) => map.has(x));

  app.innerHTML = `
    <header class="topbar">
      <button class="btn icon" id="back" aria-label="Indietro">‹</button>
      <div class="title"><b>📚 ${esc(lib.name)}</b><small>${ids.length} brani</small></div>
      <button class="btn" id="add">＋ Brani</button>
      <button class="btn icon" id="more" aria-label="Opzioni libreria">⋯</button>
    </header>
    <main>
      ${ids.length ? `<button class="btn primary big" id="play" style="width:100%;margin-bottom:14px">▶︎ Suona dall'inizio</button>` : ''}
      <ul class="list" id="ll">${ids.map((sid, i) => {
        const s = map.get(sid);
        return `<li class="item"><span class="hint" style="width:24px">${i + 1}</span>
          <div class="main" data-open="${esc(sid)}"><b>${esc(s.title || 'Senza titolo')}</b><small>${esc(s.artist || '')}</small></div>
          <button class="btn icon ghost" data-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Sposta su">▲</button>
          <button class="btn icon ghost" data-down="${i}" ${i === ids.length - 1 ? 'disabled' : ''} aria-label="Sposta giù">▼</button>
          <button class="btn icon ghost danger" data-rm="${i}" aria-label="Togli dalla libreria">✕</button></li>`;
      }).join('')}</ul>
      ${ids.length ? '' : '<div class="empty">La libreria è vuota. Tocca “＋ Brani” per aggiungerne.</div>'}
    </main>`;

  const saveIds = async (newIds) => { await db.save('libraries', { ...lib, songIds: newIds }); route(); };
  $('#back').onclick = () => go('#/libraries');
  if ($('#play')) $('#play').onclick = () => go(`#/song/${ids[0]}?lib=${lib.id}`);
  $('#ll').addEventListener('click', (e) => {
    const t = e.target.closest('[data-open],[data-up],[data-down],[data-rm]');
    if (!t) return;
    if (t.dataset.open) return go(`#/song/${t.dataset.open}?lib=${lib.id}`);
    const arr = [...ids];
    if (t.dataset.up) { const i = +t.dataset.up; [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]; }
    if (t.dataset.down) { const i = +t.dataset.down; [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]]; }
    if (t.dataset.rm) arr.splice(+t.dataset.rm, 1);
    saveIds(arr);
  });
  $('#add').onclick = () => {
    const all = [...songs].sort(byTitle);
    modal(`<h2>Aggiungi brani a “${esc(lib.name)}”</h2>
      <input class="search" type="search" placeholder="Cerca…" id="pq">
      <div class="check-list" id="pl"></div>
      <div class="actions"><span class="spacer"></span><button class="btn" data-a="no">Annulla</button><button class="btn primary" data-a="ok">Aggiungi</button></div>`, {
      onMount(m, close) {
        const sel = new Set(ids);
        const draw = () => {
          const q = $('#pq', m).value.toLowerCase();
          $('#pl', m).innerHTML = all.filter((s) => !q || `${s.title} ${s.artist}`.toLowerCase().includes(q))
            .map((s) => `<label><input type="checkbox" value="${esc(s.id)}" ${sel.has(s.id) ? 'checked' : ''}> ${esc(s.title || 'Senza titolo')} <span class="hint">${esc(s.artist || '')}</span></label>`).join('')
            || '<p class="hint">Nessun brano</p>';
        };
        draw();
        $('#pq', m).addEventListener('input', draw);
        $('#pl', m).addEventListener('change', (e) => { if (e.target.checked) sel.add(e.target.value); else sel.delete(e.target.value); });
        m.addEventListener('click', (e) => {
          const a = e.target.closest('[data-a]');
          if (!a) return;
          close();
          if (a.dataset.a === 'ok') {
            const kept = ids.filter((x) => sel.has(x));
            const added = all.map((s) => s.id).filter((x) => sel.has(x) && !ids.includes(x));
            saveIds([...kept, ...added]);
          }
        });
      },
    });
  };
  $('#more').onclick = () => modal(`<h2>${esc(lib.name)}</h2><div class="menu-list">
      <button class="btn" data-a="ren">✎ Rinomina</button>
      <button class="btn" data-a="sort">A→Z Ordina alfabeticamente</button>
      <button class="btn danger" data-a="del">🗑 Elimina libreria (i brani restano)</button></div>`, {
    onMount(m, close) {
      m.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        close();
        if (a.dataset.a === 'ren') {
          const name = await promptDialog('Nuovo nome', lib.name, 'Salva');
          if (name) { await db.save('libraries', { ...lib, name }); route(); }
        }
        if (a.dataset.a === 'sort') saveIds([...ids].sort((x, y) => byTitle(map.get(x), map.get(y))));
        if (a.dataset.a === 'del' && await confirmDialog(`Eliminare la libreria "${lib.name}"?`, 'Elimina', true)) {
          await db.remove('libraries', lib.id);
          go('#/libraries');
        }
      });
    },
  });
}

// ------------------------------------------------------------------ leggio
async function viewSong(id, libId) {
  let song = await db.get('songs', id);
  if (!song || song.deleted) return go('#/');
  let lib = libId ? await db.get('libraries', libId) : null;
  let lines = parseChordPro(song.content).lines;
  let editing = false;
  let autoScroll = false;
  let raf = 0;
  let wakeLock = null;

  let navHtml = '';
  if (lib) {
    const songs = await db.all('songs');
    const ids = (lib.songIds || []).filter((x) => songs.some((s) => s.id === x));
    const i = ids.indexOf(id);
    const prev = ids[i - 1], next = ids[i + 1];
    const name = (sid) => esc((songs.find((s) => s.id === sid) || {}).title || '');
    navHtml = `<div class="nav-stack">
      ${prev ? `<button class="fab" data-go="${prev}" title="${name(prev)}">◀︎<br>Prec.</button>` : ''}
      ${next ? `<button class="fab" data-go="${next}" title="${name(next)}">Succ.<br>▶︎</button>` : ''}</div>`;
  }

  app.innerHTML = `
    <header class="topbar player" id="bar">
      <button class="btn icon" id="back" aria-label="Indietro">‹</button>
      <div class="title"><b>${esc(song.title || 'Senza titolo')}</b><small>${esc(song.artist || '')}${lib ? ' · 📚 ' + esc(lib.name) : ''}</small></div>
      <div class="group" title="Tonalità">
        <button class="btn" id="t-down" aria-label="Abbassa di un semitono">−</button>
        <div class="val" id="t-val"></div>
        <button class="btn" id="t-up" aria-label="Alza di un semitono">＋</button>
      </div>
      <div class="group">
        <button class="btn" id="f-down" aria-label="Testo più piccolo">A−</button>
        <button class="btn" id="f-up" aria-label="Testo più grande">A＋</button>
      </div>
      <button class="btn" id="b-fit" title="Adatta il brano allo schermo">⤢ Adatta</button>
      <button class="btn icon" id="b-edit" title="Modifica accordi">✏️</button>
      <button class="btn icon" id="b-more" aria-label="Vista e altre opzioni">⋯</button>
    </header>
    <main class="song-wrap">
      <div id="edit-help" class="banner edit-help" hidden>✏️ <b>Modifica accordi:</b> tocca un accordo per cambiarlo, spostarlo o eliminarlo; tocca una lettera del testo (o un “·”) per aggiungere un accordo lì. <button class="btn primary" id="edit-done" style="min-height:36px">Fine</button></div>
      <div class="song" id="song"></div>
    </main>
    ${navHtml}
    <div class="fab-stack">
      <div class="speed" id="speed" hidden>
        <button class="fab" id="sp-down" aria-label="Più lento">−</button><span id="sp-val"></span>
        <button class="fab" id="sp-up" aria-label="Più veloce">＋</button>
      </div>
      <button class="fab" id="b-auto" aria-label="Scorrimento automatico">⏵</button>
      <button class="fab" id="b-pgup" aria-label="Torna su">▲</button>
      <button class="fab down" id="b-pgdn" aria-label="Scorri giù">▼</button>
    </div>`;

  const songEl = $('#song');
  const persist = async (patch) => {
    Object.assign(song, patch);
    song = await db.save('songs', song);
  };

  const barH = () => $('#bar').getBoundingClientRect().height;
  const fontSize = () => song.fontSize || Number(localStorage.getItem('defaultFont')) || 22;
  const minFont = () => Number(localStorage.getItem('minFont')) || 15;
  const colsSetting = () => song.columns || 'auto'; // 'auto' | 1 | 2 | 3
  const fitOn = () => song.fit !== false; // "Adatta" attivo di default
  let current = { f: 22, n: 1, fits: false };

  const applyLayout = (f, n) => {
    songEl.style.setProperty('--song-font', f + 'px');
    songEl.style.columnCount = n > 1 ? String(n) : '';
    songEl.classList.toggle('multi', n > 1);
  };
  const wrapsTooMuch = (f) => {
    // in più colonne evitiamo che tante righe vadano a capo
    let count = 0, wrapped = 0;
    for (const el of songEl.children) {
      if (el.classList.contains('blank')) continue;
      count++;
      const single = el.classList.contains('nochords') || el.classList.contains('chordonly') ? 1.3 * f : 2.45 * f;
      if (el.offsetHeight > single * 1.45) wrapped++;
    }
    return wrapped > Math.max(1, count * 0.08);
  };

  const wrappedLines = (f) => {
    let wrapped = 0;
    for (const el of songEl.children) {
      if (el.classList.contains('blank')) continue;
      const single = el.classList.contains('nochords') || el.classList.contains('chordonly') ? 1.3 * f : 2.45 * f;
      if (el.offsetHeight > single * 1.45) wrapped++;
    }
    return wrapped;
  };

  const chordsOverflow = () => {
    const limit = document.documentElement.clientWidth - 2;
    const range = document.createRange();
    for (const c of songEl.querySelectorAll('.c[data-ci]')) {
      range.selectNodeContents(c);
      if (range.getBoundingClientRect().right > limit) return true;
    }
    return false;
  };

  /** Sceglie dimensione del testo e numero di colonne per vedere più accordi possibile. */
  const layout = () => {
    const maxF = fontSize();
    const colsChoice = colsSetting() === 'auto' ? [1, 2, 3] : [Number(colsSetting())];
    if (editing) { applyLayout(maxF, 1); current = { f: maxF, n: 1, fits: false }; return; }
    const avail = window.innerHeight - barH() - 40;
    const width = songEl.clientWidth;
    const minF = fitOn() ? Math.min(minFont(), maxF) : maxF;
    for (let f = maxF; f >= minF; f--) {
      for (const n of colsChoice) {
        if (n > 1 && width / n < f * 13) continue; // colonne troppo strette
        applyLayout(f, n);
        if (songEl.scrollHeight <= avail && (n === 1 || !wrapsTooMuch(f))) { current = { f, n, fits: true }; return; }
      }
    }
    // non sta in una schermata: una colonna (o quelle scelte) e si scorre.
    // Su schermi stretti (iPhone) si rimpicciolisce il testo finché le righe non vanno a capo.
    const n = colsSetting() === 'auto' ? 1 : Number(colsSetting());
    let f = maxF;
    applyLayout(f, n);
    if (fitOn()) {
      const low = Math.min(maxF, Math.max(12, Math.min(minFont(), 14)));
      while (f > low && wrappedLines(f) > 0) applyLayout(--f, n);
    }
    current = { f, n, fits: false };
  };

  const draw = () => {
    const o = songOpts(song, lines);
    songEl.className = 'song' + (editing ? ' editing' : '');
    songEl.innerHTML = renderSongHtml(lines, { ...o, editing }) || '<p class="hint">Brano vuoto: usa ⋯ → Modifica testo.</p>';
    layout();
    if (!editing) {
      fixChordOverlaps(songEl);
      // schermi stretti: se un accordo esce dallo schermo, testo un po' più piccolo
      if (fitOn()) {
        const low = Math.min(fontSize(), 12);
        while (current.f > low && chordsOverflow()) {
          applyLayout(--current.f, current.n);
          fixChordOverlaps(songEl);
        }
      }
    }
    const kn = o.key ? keyName(o.key, o.shift, o.notation, o.accidentals) : '—';
    $('#t-val').innerHTML = `${esc(kn)}<small>${o.shift ? (o.shift > 0 ? '+' : '') + o.shift : 'originale'}</small>`;
    $('#b-fit').classList.toggle('on', fitOn());
    $('#b-edit').classList.toggle('on', editing);
    $('#edit-help').hidden = !editing;
    $('#sp-val').textContent = song.scrollSpeed || 20;
    $('.fab-stack').classList.toggle('dim', current.fits);
  };
  draw();

  const setShift = (d) => {
    let t = (song.transpose || 0) + d;
    if (t > 11) t -= 12;
    if (t < -11) t += 12;
    song.transpose = t;
    draw();
    persist({ transpose: t });
  };
  const setFont = (f) => {
    f = Math.max(12, Math.min(48, f));
    localStorage.setItem('defaultFont', f); // l'ultima dimensione scelta diventa quella predefinita
    persist({ fontSize: f }).then(draw);
  };
  $('#back').onclick = () => go(lib ? '#/lib/' + lib.id : '#/');
  $('#t-up').onclick = () => setShift(1);
  $('#t-down').onclick = () => setShift(-1);
  $('#t-val').onclick = () => { if (song.transpose) setShift(-song.transpose); };
  // con "Adatta" attivo, A−/A+ partono dalla dimensione visibile in quel momento
  $('#f-up').onclick = () => setFont((fitOn() ? current.f : fontSize()) + 2);
  $('#f-down').onclick = () => {
    const f = (fitOn() ? current.f : fontSize()) - 2;
    if (f < minFont()) localStorage.setItem('minFont', Math.max(12, f));
    setFont(f);
  };
  $('#b-fit').onclick = () => persist({ fit: !fitOn() }).then(draw);
  $('#b-edit').onclick = () => { editing = !editing; draw(); };
  $('#edit-done').onclick = () => { editing = false; draw(); };
  $('#b-more').onclick = () => playerMenu();
  $$('[data-go]').forEach((b) => (b.onclick = () => go(`#/song/${b.dataset.go}?lib=${lib.id}`)));

  const playerMenu = () => {
    const seg = (name, opts, cur) => `<div class="chips seg" data-name="${name}">${opts.map(([v, l]) => `<button class="chip ${String(cur) === String(v) ? 'sel' : ''}" data-v="${v}">${l}</button>`).join('')}</div>`;
    modal(`<h2>Vista</h2>
      <div class="hint">Notazione accordi</div>
      ${seg('notation', [['auto', 'Originale'], ['anglo', 'C D E'], ['ita', 'Do Re Mi']], song.notation || localStorage.getItem('defaultNotation') || 'auto')}
      <div class="hint">Alterazioni</div>
      ${seg('accidentals', [['auto', 'Automatiche'], ['sharp', '♯ diesis'], ['flat', '♭ bemolle']], song.accidentals || 'auto')}
      <div class="hint">Dimensione del testo</div>
      <div class="chips"><button class="chip" data-a="f-down">A− più piccolo</button><button class="chip" data-a="f-up">A＋ più grande</button>
        <button class="chip ${fitOn() ? 'sel' : ''}" data-a="fit">⤢ Adatta allo schermo</button></div>
      <div class="hint">Colonne</div>
      ${seg('columns', [['auto', 'Automatiche'], [1, '1'], [2, '2'], [3, '3']], colsSetting())}
      <p class="hint" style="margin-top:4px">“Automatiche”: se il brano è corto lo dispongo su più colonne così sta tutto in una schermata; se è lungo resta su una colonna e si scorre.</p>
      <h2 style="margin-top:16px">Brano</h2>
      <div class="menu-list">
        <button class="btn" data-a="text">📝 Modifica testo completo</button>
        <button class="btn" data-a="lib">📚 Aggiungi a una libreria</button>
        <button class="btn danger" data-a="del">🗑 Elimina brano</button>
      </div>
      <div class="actions"><span class="spacer"></span><button class="btn primary" data-a="close">Chiudi</button></div>`, {
      onMount(m, close) {
        m.addEventListener('click', async (e) => {
          const chip = e.target.closest('.seg .chip');
          if (chip) {
            const name = chip.parentElement.dataset.name;
            let v = chip.dataset.v;
            if (name === 'columns' && v !== 'auto') v = Number(v);
            $$('.chip', chip.parentElement).forEach((c) => c.classList.toggle('sel', c === chip));
            await persist({ [name]: v });
            draw();
            return;
          }
          const a = e.target.closest('[data-a]');
          if (!a) return;
          if (a.dataset.a === 'close') return close();
          if (a.dataset.a === 'f-up' || a.dataset.a === 'f-down') return $('#' + a.dataset.a).click();
          if (a.dataset.a === 'fit') { await persist({ fit: !fitOn() }); draw(); a.classList.toggle('sel', fitOn()); return; }
          close();
          if (a.dataset.a === 'text') go('#/edit/' + song.id);
          if (a.dataset.a === 'lib') addToLibraryDialog(song.id);
          if (a.dataset.a === 'del' && await confirmDialog(`Eliminare "${song.title || 'Senza titolo'}"?`, 'Elimina', true)) {
            await db.remove('songs', song.id);
            go(lib ? '#/lib/' + lib.id : '#/');
          }
        });
      },
    });
  };

  // Barra che si nasconde mentre suoni: tocca il testo per farla riapparire
  const bar = $('#bar');
  const setBar = (visible) => bar.classList.toggle('hidden', !visible);
  songEl.addEventListener('click', () => { if (!editing) setBar(bar.classList.contains('hidden')); });

  // --- scorrimento
  const page = (dir) => {
    if (dir > 0 && !editing) setBar(false);
    const lineH = current.f * 2.6;
    const amount = Math.max(100, window.innerHeight - (bar.classList.contains('hidden') ? 0 : barH()) - lineH * 1.2);
    window.scrollBy({ top: dir * amount, behavior: 'smooth' });
  };
  $('#b-pgdn').onclick = () => page(1);
  $('#b-pgup').onclick = () => {
    if (window.scrollY < 5) return;
    page(-1);
  };
  $('#b-pgup').ondblclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });

  let acc = 0, last = 0;
  const step = (ts) => {
    if (!autoScroll) return;
    if (last) {
      acc += ((song.scrollSpeed || 20) * (ts - last)) / 1000;
      if (acc >= 1) {
        const px = Math.floor(acc);
        acc -= px;
        window.scrollBy(0, px);
        if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) toggleAuto(false);
      }
    }
    last = ts;
    raf = requestAnimationFrame(step);
  };
  const toggleAuto = (on = !autoScroll) => {
    autoScroll = on;
    $('#b-auto').textContent = on ? '⏸' : '⏵';
    $('#b-auto').classList.toggle('on', on);
    $('#speed').hidden = !on;
    cancelAnimationFrame(raf);
    if (on) { last = 0; acc = 0; setBar(false); raf = requestAnimationFrame(step); }
  };
  $('#b-auto').onclick = () => toggleAuto();
  const setSpeed = (d) => {
    const v = Math.max(4, Math.min(200, (song.scrollSpeed || 20) + d));
    song.scrollSpeed = v;
    $('#sp-val').textContent = v;
    clearTimeout(setSpeed._t);
    setSpeed._t = setTimeout(() => persist({ scrollSpeed: v }), 800);
  };
  $('#sp-up').onclick = () => setSpeed((song.scrollSpeed || 20) >= 40 ? 5 : 2);
  $('#sp-down').onclick = () => setSpeed((song.scrollSpeed || 20) > 40 ? -5 : -2);

  // Tastiera / pedaliera bluetooth (le pedaliere girapagine inviano frecce, PagGiù o spazio)
  const onKey = (e) => {
    if (modalRoot.children.length || /INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
    if (['ArrowDown', 'PageDown', 'ArrowRight', ' '].includes(e.key)) { e.preventDefault(); page(1); }
    if (['ArrowUp', 'PageUp', 'ArrowLeft'].includes(e.key)) { e.preventDefault(); page(-1); }
  };
  document.addEventListener('keydown', onKey);
  let resizeT = 0;
  const onResize = () => { clearTimeout(resizeT); resizeT = setTimeout(draw, 150); };
  window.addEventListener('resize', onResize);

  // Tieni lo schermo acceso mentre si suona
  const lock = async () => {
    try { if ('wakeLock' in navigator && !document.hidden) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* non supportato */ }
  };
  const onVis = () => { if (!document.hidden) lock(); };
  lock();
  document.addEventListener('visibilitychange', onVis);

  // --- modifica accordi
  songEl.addEventListener('click', (e) => {
    if (!editing) return;
    const c = e.target.closest('[data-ci]');
    if (c) return editChordDialog(+c.dataset.li, +c.dataset.ci);
    const k = e.target.closest('.k');
    if (k) return editChordDialog(+k.dataset.li, null, +k.dataset.p);
  });

  const editChordDialog = (li, ci, pos) => {
    const o = songOpts(song, lines);
    const line = lines[li];
    const existing = ci != null ? line.chords[ci] : null;
    if (existing) pos = existing.pos;
    const shown = existing ? transposeChordString(existing.chord, o) : '';
    const ita = o.notation === 'ita' || (o.notation === 'auto' && (o.key ? o.key.ita : false));
    const roots = ita ? ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'] : ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
    const quals = ['', 'm', '7', 'm7', 'maj7', 'sus4', 'sus2', 'add9', 'dim', '6', '9'];
    const sugg = diatonicChords(o.key, o.shift, o.notation, o.accidentals);
    const used = [...new Set(lines.flatMap((l) => l.chords.map((c) => transposeChordString(c.chord, o))))].slice(0, 16);
    const ctxText = () => {
      const t = line.text || '';
      const a = Math.max(0, pos - 18), b = Math.min(t.length, pos + 18);
      const ch = t[pos] && t[pos] !== ' ' ? t[pos] : '·';
      return `${a > 0 ? '…' : ''}${esc(t.slice(a, pos))}<mark>${esc(ch)}</mark>${esc(t.slice(pos + 1, b))}${b < t.length ? '…' : ''}`;
    };
    modal(`<h2>${existing ? 'Modifica accordo' : 'Aggiungi accordo'}</h2>
      <div class="ctx" id="ctx">${ctxText()}</div>
      <input class="chord-input" id="ci" value="${esc(shown)}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="es. ${ita ? 'Lam' : 'Am'}">
      <div class="hint" style="margin-top:8px">Della tonalità</div>
      <div class="chips">${sugg.map((s) => `<button class="chip" data-set="${esc(s)}">${esc(s)}</button>`).join('')}</div>
      ${used.length ? `<div class="hint">Già nel brano</div><div class="chips">${used.map((s) => `<button class="chip" data-set="${esc(s)}">${esc(s)}</button>`).join('')}</div>` : ''}
      <div class="hint">Componi</div>
      <div class="chips">${roots.map((r) => `<button class="chip" data-root="${r}">${r}</button>`).join('')}
        <button class="chip" data-accd="#">♯</button><button class="chip" data-accd="b">♭</button></div>
      <div class="chips">${quals.map((q) => `<button class="chip" data-q="${q}">${q || 'magg.'}</button>`).join('')}
        <button class="chip" data-slash="1">/basso</button></div>
      <div class="actions">
        ${existing ? '<button class="btn danger" data-a="del">🗑 Elimina</button>' : ''}
        <button class="btn" data-a="left" aria-label="Sposta a sinistra">◀︎</button>
        <button class="btn" data-a="right" aria-label="Sposta a destra">▶︎</button>
        <span class="spacer"></span>
        <button class="btn" data-a="no">Annulla</button>
        <button class="btn primary" data-a="ok">Salva</button>
      </div>`, {
      onMount(m, close) {
        const input = $('#ci', m);
        let comp = { root: '', acc: '', q: '', bass: '' };
        let slashMode = false;
        const writeComp = () => {
          input.value = comp.root + comp.acc + comp.q + (comp.bass ? '/' + comp.bass : '');
        };
        const commit = async () => {
          const v = input.value.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
          if (!v) { if (existing) line.chords.splice(ci, 1); }
          else {
            // salva l'accordo riportandolo alla tonalità originale del brano
            const p = parseChord(v);
            // stessa notazione usata nel resto del brano (Do Re Mi oppure C D E)
            const songNotation = o.key ? (o.key.ita ? 'ita' : 'anglo') : 'auto';
            const stored = p ? formatChord(p, { shift: -o.shift, notation: songNotation, accidentals: o.accidentals, keyMajor: keyMajorOf(o.key, 0) }) : v;
            if (existing) { existing.chord = stored; existing.pos = pos; } else line.chords.push({ pos, chord: stored });
          }
          line.chords.sort((a, b) => a.pos - b.pos);
          await persist({ content: serializeChordPro(lines) });
          close();
          draw();
        };
        m.addEventListener('click', (e) => {
          const t = e.target.closest('button');
          if (!t) return;
          if (t.dataset.set != null) { input.value = t.dataset.set; comp = { root: '', acc: '', q: '', bass: '' }; return; }
          if (t.dataset.root) {
            if (slashMode) { comp.bass = t.dataset.root; slashMode = false; }
            else comp = { root: t.dataset.root, acc: '', q: '', bass: '' };
            return writeComp();
          }
          if (!comp.root && (t.dataset.accd || t.dataset.q != null || t.dataset.slash)) {
            // parti da quanto già scritto nel campo
            const mm = /^(Do|Re|Mi|Fa|Sol|La|Si|[A-G])([#b]?)([^/]*)(?:\/(.*))?$/.exec(input.value.trim());
            if (!mm) return;
            comp = { root: mm[1], acc: mm[2], q: mm[3], bass: mm[4] || '' };
          }
          if (t.dataset.accd) {
            if (comp.bass) comp.bass = comp.bass.replace(/[#b]$/, '') + t.dataset.accd;
            else comp.acc = comp.acc === t.dataset.accd ? '' : t.dataset.accd;
            return writeComp();
          }
          if (t.dataset.q != null) { comp.q = t.dataset.q; return writeComp(); }
          if (t.dataset.slash) { slashMode = true; toast('Ora scegli la nota al basso'); return; }
          const a = t.dataset.a;
          if (a === 'no') close();
          if (a === 'ok') commit();
          if (a === 'del') { input.value = ''; commit(); }
          if (a === 'left' && pos > 0) { pos--; $('#ctx', m).innerHTML = ctxText(); }
          if (a === 'right') { pos++; $('#ctx', m).innerHTML = ctxText(); }
        });
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); });
        if (!existing) setTimeout(() => input.focus(), 60);
      },
    });
  };

  const onRemote = async () => {
    const fresh = await db.get('songs', id);
    if (fresh && !fresh.deleted && fresh.updatedAt !== song.updatedAt) {
      song = fresh;
      lines = parseChordPro(song.content).lines;
      draw();
    }
  };
  window.addEventListener('leggio:remote-change', onRemote);

  cleanupView = () => {
    toggleAuto(false);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('leggio:remote-change', onRemote);
    if (wakeLock) wakeLock.release().catch(() => {});
  };
}

// ------------------------------------------------------------------ editor testo
async function viewEditor(id) {
  let song = id ? await db.get('songs', id) : null;
  let text = '';
  let title = '', artist = '';
  let sources = [];
  if (song) {
    const lines = parseChordPro(song.content).lines;
    const o = songOpts(song, lines);
    // l'editor mostra gli accordi come li vedi sul leggio (trasposizione inclusa)
    text = toChordsOverLyrics(transposeLines(lines, o));
    title = song.title || '';
    artist = song.artist || '';
  } else if (draft) {
    text = draft.text;
    title = draft.title || '';
    artist = draft.artist || '';
    sources = draft.sources || [];
  }

  app.innerHTML = `
    <header class="topbar">
      <button class="btn icon" id="back" aria-label="Annulla">‹</button>
      <div class="title"><b>${song ? 'Modifica brano' : 'Nuovo brano'}</b><small>Accordi sulla riga sopra al testo</small></div>
      <button class="btn" id="preview">👁 Anteprima</button>
      <button class="btn primary" id="save">Salva</button>
    </header>
    <main>
      ${draft && !song ? '<div class="banner">✅ Ho letto il brano. <b>Controlla</b> che accordi e testo siano corretti (confrontali con l\'originale) e poi tocca <b>Salva</b>.</div>' : ''}
      <div class="row"><label class="field" style="flex:2 1 260px"><span>Titolo</span><input id="title" value="${esc(title)}"></label>
      <label class="field" style="flex:1 1 200px"><span>Autore</span><input id="artist" value="${esc(artist)}"></label></div>
      <div class="editor-grid ${sources.length ? 'with-source' : ''}">
        <div>
          <textarea class="code" id="text" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="Scrivi o incolla qui.  Esempio:

Strofa:
C        G         Am
Questa è la mia canzone
F             G
e la suono stasera

Oppure in formato ChordPro: [C]Questa è la [G]mia canzone">${esc(text)}</textarea>
          <p class="hint">Suggerimento: metti gli accordi sulla riga sopra, allineati alla sillaba giusta. Funzionano sia C D E… sia Do Re Mi…</p>
          <div id="pv" class="song" hidden style="padding:12px;border:1px solid var(--border);border-radius:12px;background:var(--surface)"></div>
        </div>
        ${sources.length ? `<div class="source-pane"><details open><summary>Originale</summary>${sources.map((u) => `<img class="source-img" src="${u}" alt="Originale">`).join('')}</details></div>` : ''}
      </div>
    </main>`;

  const leave = async () => {
    const changed = $('#text').value !== text || $('#title').value !== title || $('#artist').value !== artist;
    if (changed && !(await confirmDialog('Uscire senza salvare le modifiche?', 'Esci senza salvare', true))) return;
    if (!song) draft = null;
    history.length > 1 ? history.back() : go('#/');
  };
  $('#back').onclick = leave;
  $('#preview').onclick = () => {
    const pv = $('#pv');
    pv.hidden = !pv.hidden;
    $('#preview').classList.toggle('on', !pv.hidden);
    if (!pv.hidden) {
      const { lines } = textToLines($('#text').value);
      pv.innerHTML = renderSongHtml(lines, { shift: 0, notation: 'auto', accidentals: 'auto', keyMajor: null });
      fixChordOverlaps(pv);
      pv.scrollIntoView({ behavior: 'smooth' });
    }
  };
  $('#save').onclick = async () => {
    const { lines, meta } = textToLines($('#text').value);
    const data = {
      ...(song || {}),
      title: $('#title').value.trim() || meta.title || guessTitle(lines) || 'Senza titolo',
      artist: $('#artist').value.trim() || meta.artist || '',
      content: serializeChordPro(lines),
      transpose: 0,
    };
    const saved = await db.save('songs', data);
    draft = null;
    toast('Brano salvato');
    location.replace('#/song/' + saved.id);
  };
}

// ------------------------------------------------------------------ import
async function viewImport() {
  let items = []; // { file, bitmap, rotation, crop }
  app.innerHTML = `
    <header class="topbar">
      <button class="btn icon" id="back" aria-label="Indietro">‹</button>
      <div class="title"><b>Nuovo brano</b><small>Da PDF, foto o testo — funziona anche senza internet</small></div>
    </header>
    <main>
      <div class="import-grid">
        <label class="btn"><span class="ico">📷</span>Scatta una foto
          <input type="file" accept="image/*" capture="environment" class="visually-hidden" id="in-cam"></label>
        <label class="btn"><span class="ico">🖼</span>Foto dalla galleria
          <input type="file" accept="image/*" multiple class="visually-hidden" id="in-img"></label>
        <label class="btn"><span class="ico">📄</span>PDF o file di testo
          <input type="file" accept="application/pdf,.pdf,.txt,.cho,.chordpro,.crd,.chopro,text/plain" class="visually-hidden" id="in-pdf"></label>
        <button class="btn" id="b-text"><span class="ico">✍️</span>Scrivi o incolla il testo</button>
      </div>
      <div id="photos"></div>
      <div id="status" hidden>
        <p id="status-text" style="margin:0;font-weight:600"></p>
        <div class="progress"><div id="status-bar"></div></div>
        <p class="hint">Il riconoscimento avviene sull'iPad, non serve la rete. Una foto può richiedere 10–40 secondi.</p>
      </div>
    </main>`;
  $('#back').onclick = () => go('#/');
  $('#b-text').onclick = () => { draft = null; go('#/new'); };

  const runImport = async (list, mode = 'auto') => {
    const st = $('#status');
    st.hidden = false;
    $$('.import-grid .btn, #photos button').forEach((b) => b.setAttribute('disabled', ''));
    const setStatus = (t, p) => {
      $('#status-text').textContent = t;
      if (p != null && Number.isFinite(p)) $('#status-bar').style.width = Math.round(p * 100) + '%';
    };
    try {
      const { lines } = await importFiles(list, { onStatus: setStatus, mode });
      if (!lines.some((l) => l.text.trim() || l.chords.length)) throw new Error('Non ho trovato testo. Prova con una foto più vicina e ben illuminata.');
      const sources = list.filter((x) => x.file.type.startsWith('image/')).map((x) => URL.createObjectURL(x.file));
      const first = (list[0].file.name || '').replace(/\.[^.]+$/, '');
      // titolo e autore vanno nei campi appositi, non nel testo del brano
      const meta = extractMeta(lines);
      draft = {
        text: toChordsOverLyrics(meta.lines),
        title: meta.title || (/^(IMG|image|photo|foto|scan)[-_ ]?\d*/i.test(first) ? '' : first),
        artist: meta.artist,
        sources,
      };
      go('#/new');
    } catch (e) {
      console.error(e);
      setStatus('⚠️ ' + (e.message || 'Errore durante la lettura'), 0);
      $$('.import-grid .btn, #photos button').forEach((b) => b.removeAttribute('disabled'));
    }
  };

  const onImages = async (files) => {
    for (const f of files) {
      try {
        const bmp = await loadBitmap(f);
        items.push({ file: f, bitmap: bmp, rotation: 0, crop: null });
      } catch { toast('Impossibile aprire ' + f.name); }
    }
    drawPhotos();
  };
  $('#in-cam').onchange = (e) => onImages([...e.target.files]);
  $('#in-img').onchange = (e) => onImages([...e.target.files]);
  $('#in-pdf').onchange = (e) => {
    const f = e.target.files[0];
    if (f) runImport([{ file: f }]);
  };

  const drawPhotos = () => {
    const box = $('#photos');
    if (!items.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<h2 style="margin:8px 0">Foto da leggere (${items.length})</h2>
      <p class="hint">Ruota la foto se serve e trascina i cerchi per ritagliare solo il foglio con gli accordi: il risultato sarà molto più preciso.</p>
      <div class="pages">${items.map((it, i) => `<div class="page-card" data-i="${i}">
        <div class="crop-box"><div class="crop-wrap"><canvas></canvas><div class="crop-rect"></div></div>
          <div class="handle" data-h="tl"></div><div class="handle" data-h="br"></div><div class="handle" data-h="tr"></div><div class="handle" data-h="bl"></div></div>
        <div class="row" style="margin-top:8px"><button class="btn" data-rot="-90">⟲</button><button class="btn" data-rot="90">⟳</button>
        <button class="btn" data-reset>Tutto</button><span class="spacer"></span><button class="btn danger" data-del>✕</button></div></div>`).join('')}</div>
      <div class="row"><button class="btn primary big" id="go-ocr">🔍 Leggi accordi e testo</button>
        <button class="btn" id="go-ocr-hard" title="Per foto scure, sfocate o con ombre">Foto difficile?</button>
        <label class="btn" style="min-height:64px">＋ Altra pagina<input type="file" accept="image/*" multiple class="visually-hidden" id="in-more"></label></div>`;
    $$('.page-card', box).forEach((card) => setupCrop(card, items[+card.dataset.i]));
    $('#go-ocr').onclick = () => runImport(items, 'auto');
    $('#go-ocr-hard').onclick = () => runImport(items, 'strong');
    $('#in-more').onchange = (e) => onImages([...e.target.files]);
    box.onclick = (e) => {
      const card = e.target.closest('.page-card');
      if (!card) return;
      const it = items[+card.dataset.i];
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.rot) { it.rotation = (it.rotation + +b.dataset.rot + 360) % 360; it.crop = null; drawPhotos(); }
      if (b.hasAttribute('data-reset')) { it.crop = null; drawPhotos(); }
      if (b.hasAttribute('data-del')) { items.splice(+card.dataset.i, 1); drawPhotos(); }
    };
  };

  const setupCrop = (card, it) => {
    const canvas = $('canvas', card);
    const prev = drawTransformed(it.bitmap, { rotation: it.rotation, maxSide: 900, minSide: 0 });
    canvas.width = prev.width;
    canvas.height = prev.height;
    canvas.getContext('2d').drawImage(prev, 0, 0);
    if (!it.crop) {
      // proponi subito il ritaglio sul foglio rilevato automaticamente
      let auto = null;
      try { auto = suggestCrop(prev); } catch { /* ignora */ }
      it.crop = auto || { x: 0, y: 0, w: 1, h: 1 };
    }
    const rect = $('.crop-rect', card);
    const place = () => {
      const k = it.crop;
      Object.assign(rect.style, { left: k.x * 100 + '%', top: k.y * 100 + '%', width: k.w * 100 + '%', height: k.h * 100 + '%' });
      const pos = { tl: [k.x, k.y], tr: [k.x + k.w, k.y], bl: [k.x, k.y + k.h], br: [k.x + k.w, k.y + k.h] };
      for (const h of $$('.handle', card)) {
        const [x, y] = pos[h.dataset.h];
        h.style.left = x * 100 + '%';
        h.style.top = y * 100 + '%';
      }
    };
    place();
    const boxEl = $('.crop-box', card);
    for (const h of $$('.handle', card)) {
      h.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        h.setPointerCapture(e.pointerId);
        const r = boxEl.getBoundingClientRect();
        const move = (ev) => {
          const x = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
          const y = Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height));
          const k = it.crop;
          let x0 = k.x, y0 = k.y, x1 = k.x + k.w, y1 = k.y + k.h;
          if (h.dataset.h.includes('l')) x0 = Math.min(x, x1 - 0.05); else x1 = Math.max(x, x0 + 0.05);
          if (h.dataset.h.includes('t')) y0 = Math.min(y, y1 - 0.05); else y1 = Math.max(y, y0 + 0.05);
          it.crop = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
          place();
        };
        const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); };
        h.addEventListener('pointermove', move);
        h.addEventListener('pointerup', up);
        h.addEventListener('pointercancel', up);
      });
    }
  };
}

// ------------------------------------------------------------------ impostazioni
function openSettings() {
  const theme = localStorage.getItem('theme') || 'auto';
  const nota = localStorage.getItem('defaultNotation') || 'auto';
  modal(`<h2>Impostazioni</h2>
    <label class="field"><span>Tema</span><select id="s-theme">
      <option value="auto" ${theme === 'auto' ? 'selected' : ''}>Automatico (come l'iPad)</option>
      <option value="light" ${theme === 'light' ? 'selected' : ''}>Chiaro</option>
      <option value="dark" ${theme === 'dark' ? 'selected' : ''}>Scuro (palco)</option></select></label>
    <label class="field"><span>Notazione predefinita degli accordi</span><select id="s-not">
      <option value="auto" ${nota === 'auto' ? 'selected' : ''}>Come nel brano originale</option>
      <option value="anglo" ${nota === 'anglo' ? 'selected' : ''}>Anglosassone (C D E F G A B)</option>
      <option value="ita" ${nota === 'ita' ? 'selected' : ''}>Italiana (Do Re Mi Fa Sol La Si)</option></select></label>
    <h2 style="margin-top:18px">Uso offline</h2>
    <p class="hint" id="s-off">${localStorage.getItem('ocrReady') ? '✅ App e riconoscimento foto/PDF scaricati: tutto funziona anche senza rete.' : '⏳ Il riconoscimento delle foto non è ancora stato scaricato per l\'uso offline.'}</p>
    <button class="btn" id="s-prep">⬇︎ Prepara per l'uso offline</button>
    <h2 style="margin-top:18px">Account e sincronizzazione</h2>
    <p class="hint">${getUser() ? `Accesso effettuato come <b>${esc(getUser().email)}</b>. Le modifiche si sincronizzano da sole quando c'è rete.` : 'Senza account i brani restano solo su questo dispositivo. Con un account li ritrovi su tutti i tuoi dispositivi.'}</p>
    <button class="btn" id="s-account">${accountLabel()}</button>
    <h2 style="margin-top:18px">Backup</h2>
    <div class="row"><button class="btn" id="s-exp">⬇︎ Esporta tutto (file)</button>
    <label class="btn">⬆︎ Importa backup<input type="file" accept=".json,application/json" class="visually-hidden" id="s-imp"></label></div>
    <div class="actions"><span class="spacer"></span><button class="btn primary" data-a="ok">Chiudi</button></div>`, {
    onMount(m, close) {
      $('#s-theme', m).onchange = (e) => { localStorage.setItem('theme', e.target.value); applyTheme(); };
      $('#s-not', m).onchange = (e) => localStorage.setItem('defaultNotation', e.target.value);
      $('#s-prep', m).onclick = async () => {
        $('#s-off', m).textContent = '⏳ Scarico il motore di riconoscimento…';
        try { await prepareOffline(true); $('#s-off', m).textContent = '✅ Pronto: tutto funziona anche senza rete.'; }
        catch { $('#s-off', m).textContent = '⚠️ Serve la connessione per scaricare i file. Riprova quando sei online.'; }
      };
      $('#s-account', m).onclick = () => { close(); openAccount(); };
      $('#s-exp', m).onclick = async () => {
        const data = { app: 'leggio', version: 1, exportedAt: new Date().toISOString(), songs: await db.all('songs'), libraries: await db.all('libraries') };
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `leggio-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      };
      $('#s-imp', m).onchange = async (e) => {
        try {
          const data = JSON.parse(await e.target.files[0].text());
          let n = 0;
          for (const kind of ['songs', 'libraries']) {
            for (const it of data[kind] || []) {
              const cur = await db.get(kind, it.id);
              if (!cur || (it.updatedAt || 0) > (cur.updatedAt || 0)) { const { dirty, ...rest } = it; await db.save(kind, rest); n++; }
            }
          }
          toast(`Importati ${n} elementi`);
          close();
          route();
        } catch { toast('File di backup non valido'); }
      };
      m.addEventListener('click', (e) => { if (e.target.closest('[data-a=ok]')) close(); });
    },
  });
}

function applyTheme() {
  const t = localStorage.getItem('theme') || 'auto';
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
}

// Scarica in anticipo tutto ciò che serve per lavorare senza rete (incluso l'OCR)
async function prepareOffline(force = false) {
  if (!force && (localStorage.getItem('ocrReady') || !navigator.onLine)) return;
  if (navigator.serviceWorker) await navigator.serviceWorker.ready;
  await warmUpOcr();
  // pdf.js
  await import('/vendor/pdfjs/pdf.min.mjs');
  await fetch('/vendor/pdfjs/pdf.worker.min.mjs').catch(() => {});
  localStorage.setItem('ocrReady', '1');
}

// ------------------------------------------------------------------ avvio
applyTheme();
window.addEventListener('hashchange', route);
db.requestPersistence();
route();
startAutoSync();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then(() => {
    // dopo il primo avvio con rete, scarica in background il motore OCR
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 4000));
    idle(() => prepareOffline().catch(() => {}), { timeout: 8000 });
  }).catch((e) => console.warn('Service worker non registrato', e));
}
