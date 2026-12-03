// Riconoscimento, trasposizione e formattazione degli accordi.
// Supporta sia la notazione anglosassone (C D E ...) sia quella italiana (Do Re Mi ...).

const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const LETTER_TO_ITA = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
const LETTER_VAL = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ITA_VAL = { do: 0, re: 2, mi: 4, fa: 5, sol: 7, la: 9, si: 11 };

// Tonalità maggiori che si scrivono con i bemolle (F, Bb, Eb, Ab, Db)
const FLAT_KEYS = new Set([5, 10, 3, 8, 1]);
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];

const ROOT = '(Do|DO|Re|RE|Mi|MI|Fa|FA|Sol|SOL|La|LA|Si|SI|[A-G])';
const ACC = '([#b♯♭]?)';
const SUFFIX = '((?:maj|Maj|MAJ|min|dim|aug|sus|add|no|mi|m|M|°|º|ø|Ø|Δ|∆|\\+|-|\\d|\\(|\\)|,|\\/(?=\\d)|[#b♯♭](?=\\d))*)';
const CHORD_RE = new RegExp(`^${ROOT}${ACC}${SUFFIX}(?:/${ROOT}${ACC})?$`);

function noteValue(name, acc) {
  const low = name.toLowerCase();
  let v = name.length === 1 ? LETTER_VAL[name] : ITA_VAL[low];
  if (acc === '#' || acc === '♯') v += 1;
  if (acc === 'b' || acc === '♭') v -= 1;
  return (v + 12) % 12;
}

/** Restituisce un oggetto accordo oppure null se la stringa non è un accordo. */
export function parseChord(str) {
  if (!str) return null;
  const s = str.trim();
  const m = CHORD_RE.exec(s);
  if (!m) return null;
  // parentesi spaiate ("DO)" in "(SOL DO)") => non è un accordo così com'è
  if ((s.match(/\(/g) || []).length !== (s.match(/\)/g) || []).length) return null;
  const [, root, acc, suffix, bass, bassAcc] = m;
  // Evita falsi positivi tipo "Mia", "Sole": il suffisso non può contenere lettere estranee (già garantito dalla regex)
  return {
    root: noteValue(root, acc),
    ita: root.length > 1,
    upper: false, // "SOL" (maiuscoletto nei PDF) viene mostrato come "Sol"
    flat: acc === 'b' || acc === '♭',
    sharp: acc === '#' || acc === '♯',
    suffix,
    bass: bass ? noteValue(bass, bassAcc) : null,
  };
}

export function isChord(str) {
  return parseChord(str) !== null;
}

/** È minore? (m, mi, min, -) ma non maj */
export function isMinor(chord) {
  const s = chord.suffix;
  return /^(m(?!aj)|mi|min|-)/.test(s);
}

/**
 * Sceglie come scrivere una nota (diesis o bemolle) in base alla tonalità.
 * keyMajor: altezza (0-11) della tonalità maggiore di riferimento.
 */
function useFlatsFor(pc, keyMajor, accidentals) {
  if (accidentals === 'flat') return true;
  if (accidentals === 'sharp') return false;
  if (keyMajor == null) return false;
  const rel = (pc - keyMajor + 12) % 12;
  if (MAJOR_SCALE.includes(rel)) return FLAT_KEYS.has(keyMajor);
  // Note fuori scala: bemolle (es. Bb in Do), tranne il #4 (es. F# in Do)
  return rel !== 6;
}

function noteName(pc, { notation, flats, upper }) {
  const name = (flats ? FLAT : SHARP)[pc];
  if (notation !== 'ita') return name;
  let ita = LETTER_TO_ITA[name[0]];
  if (upper) ita = ita.toUpperCase();
  return ita + name.slice(1);
}

/**
 * Formatta un accordo trasposto.
 * opts: { shift, notation: 'auto'|'anglo'|'ita', accidentals: 'auto'|'sharp'|'flat', keyMajor }
 */
export function formatChord(chord, opts = {}) {
  const shift = opts.shift || 0;
  const notation = opts.notation === 'auto' || !opts.notation ? (chord.ita ? 'ita' : 'anglo') : opts.notation;
  const root = (chord.root + shift + 120) % 12;
  let flats;
  if (shift === 0 && (opts.accidentals || 'auto') === 'auto' && (chord.flat || chord.sharp)) {
    flats = chord.flat; // nessuna trasposizione: mantieni la grafia originale
  } else {
    flats = useFlatsFor(root, opts.keyMajor, opts.accidentals);
  }
  let out = noteName(root, { notation, flats, upper: chord.upper }) + translateSuffix(chord.suffix, chord.ita, notation === 'ita');
  if (chord.bass != null) {
    const b = (chord.bass + shift + 120) % 12;
    const bFlats = shift === 0 && (opts.accidentals || 'auto') === 'auto'
      ? flats : useFlatsFor(b, opts.keyMajor, opts.accidentals);
    out += '/' + noteName(b, { notation, flats: bFlats, upper: chord.upper });
  }
  return out;
}

/**
 * Converte i suffissi tra le due tradizioni quando cambia la notazione:
 * in italiano "7+" è la settima maggiore (Do7+ = Cmaj7).
 */
function translateSuffix(suffix, fromIta, toIta) {
  if (fromIta === toIta || !suffix) return suffix;
  if (toIta) return suffix.replace(/^(?:maj|Maj|MAJ|M|Δ|∆)7/, '7+').replace(/^(?:maj|Δ|∆)(?=$|\d)/, '7+');
  return suffix.replace(/^7\+/, 'maj7').replace(/^-(?=$|\d)/, 'm');
}

/** Traspone una stringa-accordo; se non è un accordo la restituisce invariata. */
export function transposeChordString(str, opts) {
  const c = parseChord(str);
  return c ? formatChord(c, opts) : str;
}

/**
 * Tonalità del brano dedotta da tutti gli accordi: si sceglie la tonalità maggiore
 * in cui gli accordi "stanno meglio" (I IV V, ii iii vi, vii°), con peso extra al
 * primo e all'ultimo accordo; poi si decide tra maggiore e relativa minore.
 */
export function detectKey(chordStrings) {
  const chords = chordStrings.map(parseChord).filter(Boolean);
  if (!chords.length) return null;
  const ita = chords[0].ita;
  const first = chords[0], last = chords[chords.length - 1];
  const isDim = (c) => /dim|°|º|ø|Ø|m7b5/.test(c.suffix);
  let best = null;
  for (let k = 0; k < 12; k++) {
    let score = 0;
    for (const c of chords) {
      const rel = (c.root - k + 12) % 12;
      const minor = isMinor(c);
      if (isDim(c)) score += rel === 11 ? 1 : -0.3;
      else if ([0, 5, 7].includes(rel) && !minor) score += 1.2;
      else if ([2, 4, 9].includes(rel) && minor) score += 1;
      else if (rel === 4 && !minor) score += 0.4; // dominante secondaria (es. E in Do)
      else if (rel === 10 && !minor) score += 0.3; // bVII preso in prestito
      else score -= 0.6;
    }
    for (const c of [first, last]) {
      const rel = (c.root - k + 12) % 12;
      if (rel === 0 && !isMinor(c)) score += 1.5;
      if (rel === 9 && isMinor(c)) score += 1.2;
    }
    if (!best || score > best.score) best = { k, score };
  }
  const k = best.k, mt = (k + 9) % 12;
  const isMinorTonic = (c) => c.root === mt && isMinor(c);
  const isMajorTonic = (c) => c.root === k && !isMinor(c);
  const minor = isMinorTonic(last) || (isMinorTonic(first) && !isMajorTonic(last));
  return { root: minor ? mt : k, minor, ita };
}

export function keyMajorOf(key, shift = 0) {
  if (!key) return null;
  const r = (key.root + shift + 120) % 12;
  return key.minor ? (r + 3) % 12 : r;
}

export function keyName(key, shift, notation, accidentals) {
  if (!key) return '';
  const c = { root: key.root, ita: key.ita, upper: false, flat: false, sharp: false, suffix: key.minor ? 'm' : '', bass: null };
  return formatChord(c, { shift, notation, accidentals, keyMajor: keyMajorOf(key, shift) });
}

/** Accordi diatonici della tonalità (suggerimenti rapidi nell'editor). */
export function diatonicChords(key, shift, notation, accidentals) {
  if (!key) key = { root: 0, minor: false, ita: notation === 'ita' };
  const keyMajor = keyMajorOf(key, shift);
  // [distanza dalla tonica maggiore relativa, suffisso]
  const degrees = key.minor
    ? [[9, 'm'], [2, 'm'], [4, ''], [4, '7'], [5, ''], [0, ''], [7, ''], [4, 'm']]
    : [[0, ''], [2, 'm'], [4, 'm'], [5, ''], [7, ''], [7, '7'], [9, 'm'], [10, '']];
  const ita = notation === 'ita' || (notation !== 'anglo' && key.ita);
  const list = degrees.map(([d, suf]) => formatChord(
    { root: (keyMajor + d) % 12, ita, upper: false, flat: false, sharp: false, suffix: suf, bass: null },
    { shift: 0, notation: ita ? 'ita' : 'anglo', accidentals, keyMajor }
  ));
  return [...new Set(list)];
}

/** Estensioni scritte staccate dall'accordo, es. "E7 (#9)" o "C (add9)" */
export const EXTENSION_RE = /^\((?:[#b+\-]?\d+|add\d+|sus\d?|no\d|maj7?|[#b]\d+[,/][#b]?\d+)\)$/;

/**
 * Riattacca all'accordo le parti scritte staccate o a pedice:
 * ["E7","(#9)"] -> ["E7(#9)"], ["LA-","7/SOL"] -> ["LA-7/SOL"], ["RE","4/7"], ["DO","7+"], ["SOL","/SI"].
 */
export function mergeExtensions(tokens, getText, join) {
  const out = [];
  for (const t of tokens) {
    const prev = out[out.length - 1];
    const tt = getText(t);
    if (prev && (EXTENSION_RE.test(tt) || /^[\d+/]/.test(tt)) && fixChordToken(getText(prev))) {
      const joined = getText(prev) + tt;
      if (fixChordToken(joined) || EXTENSION_RE.test(tt)) { out[out.length - 1] = join(prev, t); continue; }
    }
    out.push(t);
  }
  return out;
}

/** Applica mergeExtensions solo se la riga, così unita, è una riga di accordi (mai sul testo). */
export function mergeChordRow(tokens, getText, join) {
  const merged = mergeExtensions(tokens, getText, join);
  return merged.length !== tokens.length && classifyTokens(merged.map(getText)) ? merged : tokens;
}

/** Token di una riga di accordi che non sono accordi ma vanno ignorati (barre, ripetizioni...). */
const FILLER_RE = /^(\||\|\||\/|-|–|x\d+|\(x\d+\)|\d+x|N\.?C\.?|%|:|\.|\.\.\.|\(|\)|\[|\]|\|:|:\|)$/i;

/** Corregge errori tipici dell'OCR sugli accordi ("Arn" -> "Am", "6" -> "G"). */
export function fixChordToken(tok, aggressive = false) {
  let t = tok.trim().replace(/♯/g, '#').replace(/♭/g, 'b')
    .replace(/[\u2010-\u2013\u2212\uFE63\uFF0D]/g, '-').replace(/\u00AD/g, '').replace(/-{2,}/g, '-');
  if (isChord(t)) return t;
  const stripped = t.replace(/^[([{'"`.,]+|[)\]}'"`.,;:!]+$/g, '');
  const variants = [
    stripped,
    stripped.replace(/-{2,}/g, '-'), // "SI--" (trattino doppio) -> "SI-"
    stripped.replace(/rn/g, 'm').replace(/nn/g, 'm'),
    stripped.replace(/(?<=^[A-G][#b]?)(?:ni|rm|n)(?=\d*$)/, 'm'),
  ];
  if (aggressive) {
    // scambi tipici dell'OCR in righe che sono sicuramente di accordi.
    // Ogni correzione viene provata da sola e anche tutte insieme ("Fasm?" -> "Fa#m7").
    const R = '(?:Do|Re|Mi|Fa|Sol|La|Si|[A-G])';
    const fixes = [
      (v) => ({ '6': 'G', '8': 'B', '0': 'D', 'O': 'D', '€': 'C' }[v[0]] ? { '6': 'G', '8': 'B', '0': 'D', 'O': 'D', '€': 'C' }[v[0]] + v.slice(1) : v),
      (v) => (/^(do|re|mi|fa|sol|la|si)/.test(v) ? v[0].toUpperCase() + v.slice(1) : v),
      (v) => v.replace(new RegExp(`^(${R})[sH‡]((?:m|dim|aug|sus|maj|\\d|\\(|7|°|\\/).*|)$`), '$1#$2'),
      (v) => v.replace(/\?/g, '7').replace(/(?<=\d)[Il|]$/, '').replace(/\$$/, ''),
      (v) => v.replace(new RegExp(`^(${R}[#b]?)[oO0º](7?)$`), '$1°$2'),
      (v) => v.replace(/7[*t]$/, '7+'),
    ];
    for (const base of [...variants]) {
      if (!base) continue;
      let all = base;
      for (const f of fixes) { variants.push(f(base)); all = f(all); }
      variants.push(all);
    }
  }
  for (const v of variants) if (v && isChord(v)) return v;
  return null;
}

/**
 * Una riga è "di accordi" se (quasi) ogni token è un accordo o un riempitivo.
 * Tollera qualche token illeggibile (foto non nitide) se la riga è chiaramente di accordi.
 */
export function classifyTokens(tokens) {
  let chords = 0, strict = 0, unknown = 0, unknownLong = 0;
  for (const t of tokens) {
    if (FILLER_RE.test(t)) continue;
    if (fixChordToken(t)) { chords++; strict++; }
    else if (fixChordToken(t, true)) chords += 0.8;
    else { unknown++; if (t.length > 3) unknownLong++; }
  }
  if (strict === 0) return false;
  if (unknown === 0) return true;
  return chords >= 2 && unknownLong === 0 && chords / (chords + unknown) >= 0.7;
}

/**
 * Riga di accordi con un'indicazione in mezzo, es. "Re9 La9 Mi (Bridge:Si La Mi Re La Si)".
 * Restituisce { head, label, tail }: accordi prima, etichetta ("Bridge"), accordi dopo.
 */
const LABEL_TOKEN_RE = /^[([]?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9.'’]{1,20}):(.*)$/;
export function splitAnnotatedRow(tokens, getText, withText) {
  const clean = (s) => s.replace(/^[([]+/, '').replace(/[)\]]+$/, '');
  for (let k = 0; k < tokens.length; k++) {
    const t = getText(tokens[k]);
    const m = LABEL_TOKEN_RE.exec(t);
    if (!m || fixChordToken(t)) continue;
    const head = tokens.slice(0, k);
    let tail = tokens.slice(k + 1);
    if (m[2]) tail = [withText(tokens[k], m[2], t.length - m[2].length), ...tail];
    tail = tail.map((x) => withText(x, clean(getText(x)), 0)).filter((x) => getText(x));
    if (!tail.length || !classifyTokens(tail.map(getText))) return null;
    if (head.length && !classifyTokens(head.map(getText))) return null;
    return { head, label: m[1], tail };
  }
  return null;
}

/** Estrae l'accordo da un token di una riga di accordi (correzioni OCR comprese). */
export function chordFromToken(t) {
  const c = fixChordToken(t) || fixChordToken(t, true);
  if (!c) return null;
  // forma normalizzata: "SOL" -> "Sol", "♯" -> "#"
  const p = parseChord(c);
  return p ? formatChord(p, { shift: 0 }) : c;
}
