// Modello del brano: una lista di righe { text, chords: [{ pos, chord }] }.
// Il contenuto viene salvato in formato ChordPro (accordi tra parentesi quadre dentro il testo).

import { classifyTokens, fixChordToken, chordFromToken, transposeChordString, mergeChordRow, splitAnnotatedRow } from './chords.js';

const DIRECTIVE_RE = /^\{\s*([a-zA-Z_]+)\s*(?::\s*(.*?))?\s*\}$/;

/** ChordPro -> righe. I metadati ({title}, {artist}, {key}) vengono restituiti a parte. */
export function parseChordPro(content) {
  const meta = {};
  const lines = [];
  for (const raw of String(content || '').replace(/\r\n?/g, '\n').split('\n')) {
    const d = DIRECTIVE_RE.exec(raw.trim());
    if (d) {
      const name = d[1].toLowerCase();
      const value = d[2] || '';
      if (name === 't' || name === 'title') meta.title = value;
      else if (name === 'st' || name === 'subtitle' || name === 'artist') meta.artist = value;
      else if (name === 'key') meta.key = value;
      else if (['c', 'comment', 'ci', 'comment_italic', 'cb', 'comment_box'].includes(name)) lines.push({ text: value, chords: [] });
      else if (['soc', 'start_of_chorus'].includes(name)) lines.push({ text: value || 'Rit.', chords: [] });
      continue; // altre direttive ignorate
    }
    const chords = [];
    let text = '';
    const re = /\[([^\]]*)\]/g;
    let last = 0;
    let m;
    while ((m = re.exec(raw))) {
      text += raw.slice(last, m.index);
      const ch = m[1].trim();
      if (ch) chords.push({ pos: text.length, chord: ch });
      last = re.lastIndex;
    }
    text += raw.slice(last);
    lines.push({ text: text.replace(/\s+$/, ''), chords });
  }
  // rimuovi righe vuote in coda
  while (lines.length && !lines[lines.length - 1].text && !lines[lines.length - 1].chords.length) lines.pop();
  return { meta, lines };
}

/** Righe -> ChordPro */
export function serializeChordPro(lines) {
  return lines.map((l) => {
    let text = l.text;
    const chords = [...l.chords].sort((a, b) => a.pos - b.pos);
    const maxPos = chords.length ? chords[chords.length - 1].pos : 0;
    if (text.length < maxPos) text = text.padEnd(maxPos, ' ');
    let out = '';
    let last = 0;
    for (const c of chords) {
      out += text.slice(last, c.pos) + `[${c.chord}]`;
      last = c.pos;
    }
    return (out + text.slice(last)).replace(/\s+$/, '');
  }).join('\n');
}

export function looksLikeChordPro(text) {
  const m = text.match(/\[([^\]\n]{1,12})\]/g) || [];
  return m.filter((x) => fixChordToken(x.slice(1, -1))).length >= 2;
}

/** Applica una trasposizione (e notazione) direttamente agli accordi delle righe. */
export function transposeLines(lines, opts) {
  return lines.map((l) => ({
    text: l.text,
    chords: l.chords.map((c) => ({ pos: c.pos, chord: transposeChordString(c.chord, opts) })),
  }));
}

// ---------------------------------------------------------------------------
// Formato "accordi sopra il testo" (quello tipico dei PDF e dei siti di accordi)
// ---------------------------------------------------------------------------

function tokenize(line) {
  const out = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(line))) out.push({ text: m[0], col: m.index });
  return mergeChordRow(out, (t) => t.text, (a, b) => ({ text: a.text + b.text, col: a.col }));
}

function chordLineTokens(line) {
  const toks = tokenize(line);
  if (!toks.length) return null;
  // Etichetta iniziale tipo "Intro:" seguita da accordi
  let label = null;
  let rest = toks;
  if (toks.length > 1 && /:$/.test(toks[0].text) && !fixChordToken(toks[0].text)) {
    label = toks[0];
    rest = toks.slice(1);
  }
  const toChords = (ts) => ts.map((t) => ({ pos: t.col, chord: chordFromToken(t.text) })).filter((c) => c.chord);
  if (!classifyTokens(rest.map((t) => t.text))) {
    // "Re9 La9 Mi (Bridge:Si La Mi)" -> accordi + etichetta + accordi
    if (label) return null;
    const sp = splitAnnotatedRow(toks, (t) => t.text, (t, text, off) => ({ text, col: t.col + off }));
    if (!sp) return null;
    const extra = { label: { text: sp.label + ':', col: 0 }, chords: toChords(sp.tail) };
    if (!sp.head.length) return extra;
    return { label: null, chords: toChords(sp.head), extra };
  }
  return { label, chords: toChords(rest) };
}

const chordOnly = (chords) => {
  const base = Math.min(...chords.map((c) => c.pos));
  return { text: '', chords: chords.map((c) => ({ ...c, pos: c.pos - base })) };
};

/** Testo "accordi sopra parole" (font a spaziatura fissa) -> righe */
export function fromChordsOverLyrics(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const lines = [];
  for (let i = 0; i < src.length; i++) {
    const line = src[i].replace(/\s+$/, '');
    const cl = line.trim() ? chordLineTokens(line) : null;
    if (!cl) {
      lines.push({ text: line, chords: [] });
      continue;
    }
    let chords = cl.chords;
    if (cl.label) {
      // "Intro: C G" -> etichetta + riga di soli accordi
      lines.push({ text: cl.label.text, chords: [] });
      lines.push(chordOnly(chords));
      continue;
    }
    const addExtra = () => { if (cl.extra) lines.push({ text: cl.extra.label.text, chords: [] }, chordOnly(cl.extra.chords)); };
    const next = src[i + 1] != null ? src[i + 1].replace(/\s+$/, '') : null;
    if (next != null && next.trim() && !chordLineTokens(next)) {
      // Riga di accordi + riga di testo: unisci
      lines.push({ text: next, chords });
      i++;
      addExtra();
    } else {
      // Riga di soli accordi (intro, strumentale...)
      lines.push(chordOnly(chords));
      addExtra();
    }
  }
  return trimLines(lines);
}

/** Righe -> testo "accordi sopra parole" */
export function toChordsOverLyrics(lines) {
  const out = [];
  for (const l of lines) {
    const chords = [...l.chords].sort((a, b) => a.pos - b.pos);
    if (chords.length) {
      let cl = '';
      for (const c of chords) {
        let pos = Math.max(c.pos, cl.length ? cl.length + 1 : 0);
        cl = cl.padEnd(pos, ' ') + c.chord;
      }
      out.push(cl);
      if (l.text.trim()) out.push(l.text);
    } else {
      out.push(l.text);
    }
  }
  return out.join('\n');
}

function trimLines(lines) {
  // Comprimi righe vuote multiple e togli quelle iniziali/finali
  const out = [];
  for (const l of lines) {
    const empty = !l.text.trim() && !l.chords.length;
    if (empty && (!out.length || isEmpty(out[out.length - 1]))) continue;
    out.push(l);
  }
  while (out.length && isEmpty(out[out.length - 1])) out.pop();
  return out;
}

function isEmpty(l) {
  return !l.text.trim() && !l.chords.length;
}

// ---------------------------------------------------------------------------
// Conversione da "layout" (parole con coordinate X/Y) — usata per PDF e OCR
// ---------------------------------------------------------------------------

/**
 * words: [{ text, x0, x1, y0, y1 }] (coordinate in pixel/punti, y crescente verso il basso)
 * Raggruppa le parole in righe, riconosce le righe di accordi e posiziona
 * ogni accordo sopra la lettera corretta del testo sottostante.
 */
export function fromLayoutWords(words) {
  words = words.filter((w) => w.text && w.text.trim());
  if (!words.length) return [];
  const heights = words.map((w) => w.y1 - w.y0).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 10;
  let tw = 0, tc = 0;
  for (const w of words) { tw += w.x1 - w.x0; tc += w.text.length; }
  const charW = tc ? tw / tc : medH * 0.5;

  // Fogli su più colonne: si legge prima la colonna di sinistra, poi quella di destra
  const { header, columns } = splitColumns(words, charW, medH);
  const out = [];
  const push = (lines) => {
    if (!lines.length) return;
    if (out.length) out.push({ text: '', chords: [] });
    out.push(...lines);
  };
  if (header.length) push(layoutColumn(header, charW, medH));
  for (const col of columns) push(layoutColumn(col, charW, medH));
  return trimLines(out);
}

/** Raggruppa le parole in righe (stessa altezza sulla pagina). */
function groupRows(words, medH) {
  const sorted = [...words].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
  const rows = [];
  for (const w of sorted) {
    const cy = (w.y0 + w.y1) / 2;
    const row = rows[rows.length - 1];
    if (row && Math.abs(cy - row.cy) < medH * 0.55) {
      row.words.push(w);
      row.cy = (row.cy * (row.words.length - 1) + cy) / row.words.length;
      row.y0 = Math.min(row.y0, w.y0);
      row.y1 = Math.max(row.y1, w.y1);
    } else {
      rows.push({ words: [w], cy, y0: w.y0, y1: w.y1 });
    }
  }
  return rows;
}

/**
 * Cerca uno "spazio bianco verticale" (canalino) che separi le parole in colonne.
 * Restituisce le colonne in ordine di lettura e le righe d'intestazione (es. titolo
 * che attraversa le colonne).
 */
function splitColumns(words, charW, medH, depth = 0) {
  const single = { header: [], columns: [words] };
  if (words.length < 12 || depth > 2) return single;
  const minX = Math.min(...words.map((w) => w.x0));
  const maxX = Math.max(...words.map((w) => w.x1));
  const width = maxX - minX;
  const bin = Math.max(0.5, charW / 2);
  const n = Math.ceil(width / bin) + 2;
  const cov = new Float32Array(n);
  for (const w of words) {
    for (let k = Math.floor((w.x0 - minX) / bin); k <= Math.floor((w.x1 - minX) / bin); k++) cov[k]++;
  }
  const allowed = Math.floor(words.length * 0.02); // poche parole possono attraversare il canalino (rumore OCR)
  const rowCount = (ws) => groupRows(ws, medH).length;
  let best = null;
  for (let k = 0; k < n;) {
    if (cov[k] > allowed) { k++; continue; }
    let e = k;
    while (e + 1 < n && cov[e + 1] <= allowed) e++;
    const runW = (e - k + 1) * bin;
    const gx = minX + ((k + e + 1) / 2) * bin;
    k = e + 1;
    if (runW < charW * 3.5) continue;
    if (gx - minX < width * 0.2 || maxX - gx < width * 0.2) continue;
    const crossing = (w) => w.x0 < gx && w.x1 > gx;
    const left = words.filter((w) => !crossing(w) && (w.x0 + w.x1) / 2 < gx);
    const right = words.filter((w) => !crossing(w) && (w.x0 + w.x1) / 2 >= gx);
    if (left.length < words.length * 0.15 || right.length < words.length * 0.15) continue;
    if (rowCount(left) < 3 || rowCount(right) < 3) continue;
    // le due colonne devono sovrapporsi in verticale (altrimenti sono blocchi uno sotto l'altro)
    const top = Math.max(Math.min(...left.map((w) => w.y0)), Math.min(...right.map((w) => w.y0)));
    const bottom = Math.min(Math.max(...left.map((w) => w.y1)), Math.max(...right.map((w) => w.y1)));
    if (bottom - top < medH * 4) continue;
    if (!best || runW > best.runW) best = { runW, gx, left, right, crossing };
  }
  if (!best) return single;

  // Righe che attraversano il canalino (titolo, intestazione) e stanno sopra le colonne
  const rows = groupRows(words, medH);
  // inizio delle colonne = dove sono presenti entrambe
  const colTop = Math.max(Math.min(...best.left.map((w) => w.y0)), Math.min(...best.right.map((w) => w.y0)));
  const header = [];
  const headerSet = new Set();
  for (const r of rows) {
    if (r.y1 <= colTop + medH * 0.3 && (r.words.some(best.crossing) || r.y1 < colTop - medH * 0.2)) {
      for (const w of r.words) { header.push(w); headerSet.add(w); }
    }
  }
  const leftW = words.filter((w) => !headerSet.has(w) && (w.x0 + w.x1) / 2 < best.gx);
  const rightW = words.filter((w) => !headerSet.has(w) && (w.x0 + w.x1) / 2 >= best.gx);
  const L = splitColumns(leftW, charW, medH, depth + 1);
  const R = splitColumns(rightW, charW, medH, depth + 1);
  return { header: [...header, ...L.header], columns: [...L.columns, ...R.header.length ? [R.header] : [], ...R.columns] };
}

/** Converte le parole di una singola colonna in righe del brano. */
function layoutColumn(words, charW, medH) {
  const rows = groupRows(words, medH);
  for (const r of rows) {
    r.words.sort((a, b) => a.x0 - b.x0);
    r.words = mergeChordRow(r.words, (w) => w.text, (a, b) => ({ ...a, text: a.text + b.text, x1: b.x1 }));
    r.isChord = classifyTokens(r.words.map((w) => w.text));
    if (!r.isChord) {
      // "Re9 La9 Mi (Bridge:Si La Mi)": accordi + indicazione con altri accordi
      const sp = splitAnnotatedRow(r.words, (w) => w.text, (w, text, off) => ({ ...w, text, x0: w.x0 + off * charW }));
      if (sp) {
        r.isChord = true;
        if (sp.head.length) { r.words = sp.head; r.extra = sp; } else { r.words = sp.tail; r.labelBefore = sp.label; }
      }
    }
  }
  const chordOnlyRow = (ws) => {
    const cw = ws.map((w) => ({ w, chord: chordFromToken(w.text) })).filter((x) => x.chord);
    const base = Math.min(...cw.map((x) => x.w.x0));
    let prevEnd = -1;
    return {
      text: '',
      chords: cw.map(({ w, chord }) => {
        const pos = Math.max(Math.round((w.x0 - base) / charW), prevEnd + 1);
        prevEnd = pos + chord.length;
        return { pos, chord };
      }),
    };
  };

  // distanza tipica tra righe consecutive: un salto molto più grande = riga vuota (cambio strofa)
  const gaps = [];
  for (let k = 1; k < rows.length; k++) gaps.push(rows[k].y0 - rows[k - 1].y1);
  gaps.sort((a, b) => a - b);
  const typGap = gaps.length ? Math.max(0, gaps[Math.floor(gaps.length * 0.4)]) : 0;
  const blankGap = typGap + medH * 0.75;

  const lines = [];
  let prevBottom = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    // riga vuota se c'è un salto verticale ampio (separazione tra strofe)
    if (prevBottom != null && r.y0 - prevBottom > blankGap && lines.length) lines.push({ text: '', chords: [] });
    prevBottom = r.y1;

    if (!r.isChord) {
      lines.push(textFromRow(r, charW).line);
      continue;
    }
    if (r.labelBefore) lines.push({ text: r.labelBefore + ':', chords: [] });
    const chordWords = r.words.map((w) => ({ w, chord: chordFromToken(w.text) })).filter((x) => x.chord);
    const next = rows[i + 1];
    const close = next && !next.isChord && next.y0 - r.y1 < blankGap;
    if (close) {
      const { line, xToPos } = textFromRow(next, charW);
      let lastPos = -1;
      line.chords = chordWords.map(({ w, chord }) => {
        let pos = Math.max(xToPos(w.x0), lastPos + 1);
        lastPos = pos;
        return { pos, chord };
      });
      lines.push(line);
      prevBottom = next.y1;
      i++;
    } else {
      lines.push(chordOnlyRow(r.words));
    }
    if (r.extra) lines.push({ text: r.extra.label + ':', chords: [] }, chordOnlyRow(r.extra.tail));
  }
  return trimLines(lines);
}

/** Costruisce il testo di una riga e una funzione che converte X -> indice carattere. */
function textFromRow(row, charW) {
  let text = '';
  const spans = [];
  for (let k = 0; k < row.words.length; k++) {
    const w = row.words[k];
    if (k > 0) {
      const gap = w.x0 - row.words[k - 1].x1;
      text += ' '.repeat(Math.max(1, Math.min(8, Math.round(gap / charW) > 2 ? Math.round(gap / charW) : 1)));
    }
    spans.push({ start: text.length, w });
    text += w.text;
  }
  const xToPos = (x) => {
    const first = spans[0];
    if (x <= first.w.x0) return 0;
    for (let k = 0; k < spans.length; k++) {
      const { start, w } = spans[k];
      const len = w.text.length;
      const cw = (w.x1 - w.x0) / Math.max(1, len);
      if (x < w.x1) {
        if (x < w.x0) {
          // nello spazio prima della parola: aggancia all'inizio della parola se vicino
          return w.x0 - x < cw * 1.2 ? start : Math.max(0, start - 1);
        }
        return start + Math.min(len - 1, Math.max(0, Math.round((x - w.x0) / cw)));
      }
    }
    const last = spans[spans.length - 1];
    return last.start + last.w.text.length + Math.max(1, Math.round((x - last.w.x1) / charW));
  };
  return { line: { text, chords: [] }, xToPos };
}

/**
 * Estrae titolo e autore dalle prime righe del testo importato e li toglie dal brano.
 * Riconosce righe tipo "(Testo e musica: Mario Rossi)" o "di Mario Rossi".
 */
export function extractMeta(lines) {
  lines = [...lines];
  const meta = { title: '', artist: '' };
  const AUTHOR_RE = /^\(?\s*(?:testo\s+e\s+musica|parole\s+e\s+musica|musica\s+e\s+testo|testo|musica|autore|autori|di|by|words\s+and\s+music)\s*(?:[:\-–]|di)?\s*(.+?)\s*\)?\s*$/i;
  const head = () => lines.findIndex((l) => l.text.trim() || l.chords.length);
  for (let k = 0; k < 3; k++) {
    const i = head();
    if (i < 0 || i > 2) break;
    const l = lines[i];
    if (l.chords.length) break;
    const t = l.text.trim();
    const am = AUTHOR_RE.exec(t);
    if (am && !meta.artist && (t.startsWith('(') || /:/.test(t))) {
      meta.artist = am[1].replace(/[)"”]+$/, '').trim().slice(0, 80);
    } else if (!meta.title && t.length <= 80 && !/[.!?,;]$/.test(t) && !isSectionLabel(t)) {
      meta.title = t.replace(/^["“”«»'‘’\s]+|["“”«»'‘’\s]+$/g, '');
      // "A BRACCIA APERTE" -> "A braccia aperte"
      if (/[A-ZÀ-Ý]{3}/.test(meta.title) && meta.title === meta.title.toUpperCase()) {
        meta.title = meta.title.charAt(0) + meta.title.slice(1).toLowerCase();
      }
    } else break;
    lines.splice(0, i + 1);
  }
  while (lines.length && !lines[0].text.trim() && !lines[0].chords.length) lines.shift();
  return { ...meta, lines };
}

/** Indovina titolo/artista dalle prime righe di testo importato. */
export function guessTitle(lines) {
  const first = lines.find((l) => l.text.trim() && !l.chords.length);
  if (!first) return '';
  const idx = lines.indexOf(first);
  // Solo se è tra le primissime righe
  return idx <= 2 ? first.text.trim().slice(0, 80) : '';
}

const SECTION_RE = /^\s*[\[(]?\s*(strofa|rit(?:ornello)?|chorus|ritornello|verse|bridge|ponte|intro|outro|finale|coda|special|pre-?chorus|pre-?rit(?:ornello)?|inciso|interludio|solo|strumentale|instrumental)\b[^a-z]*$/i;

export function isSectionLabel(text) {
  const t = text.trim();
  if (!t) return false;
  return SECTION_RE.test(t) || (/:$/.test(t) && t.length <= 24);
}

/**
 * Molti PDF (es. Word con maiuscoletto, pedici, grassetti) spezzano una parola in più pezzi:
 * "S" + "OL", "B" + "RACCIA", "7" + "/SOL". Si riuniscono i pezzi attaccati sulla stessa riga.
 */
export function joinFragments(words) {
  const sorted = [...words].sort((a, b) => a.x0 - b.x0);
  const out = [];
  for (const w of sorted) {
    const h = w.y1 - w.y0;
    let best = null;
    if (out.some((r) => r.text === w.text && Math.abs(r.x0 - w.x0) < h * 0.3 && Math.abs(r.y0 - w.y0) < h * 0.3)) continue;
    for (const r of out) {
      const minH = Math.min(h, r.y1 - r.y0);
      const overlap = Math.min(w.y1, r.y1) - Math.max(w.y0, r.y0);
      const gap = w.x0 - r.x1;
      if (overlap >= minH * 0.3 && gap > -minH * 0.3 && gap < Math.max(h, r.y1 - r.y0) * 0.1) {
        if (!best || Math.abs(gap) < Math.abs(best.gap)) best = { r, gap };
      }
    }
    if (best) {
      const r = best.r;
      // testo ripetuto nello stesso punto (grassetto "finto" di Word disegna il testo due volte):
      // "SI-" + "-" sovrapposto non deve diventare "SI--"
      const w0 = w.x1 - w.x0;
      if (best.gap < 0 && -best.gap >= w0 * 0.5 && r.text.endsWith(w.text)) continue;
      r.text += w.text;
      r.x1 = Math.max(r.x1, w.x1);
      // la riga è quella del pezzo più grande (i pedici non spostano la parola)
      if (h > r.y1 - r.y0) { r.y0 = w.y0; r.y1 = w.y1; }
    } else {
      out.push({ ...w });
    }
  }
  return out;
}
