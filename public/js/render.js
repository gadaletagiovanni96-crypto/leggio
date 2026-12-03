// Disegna il brano: ogni accordo sta esattamente sopra la sillaba a cui appartiene,
// e le righe vanno a capo solo tra le parole (mai a metà parola).
import { parseChord, formatChord } from './chords.js';
import { isSectionLabel } from './song.js';

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * opts: { shift, notation, accidentals, keyMajor, editing }
 */
export function renderSongHtml(lines, opts) {
  const fmt = (ch) => {
    const p = parseChord(ch);
    return p ? formatChord(p, opts) : ch;
  };
  let html = '';
  lines.forEach((line, li) => {
    const chords = [...line.chords].map((c, ci) => ({ ...c, ci })).sort((a, b) => a.pos - b.pos);
    const hasText = line.text.trim().length > 0;
    if (!hasText && !chords.length) {
      html += `<div class="line blank" data-li="${li}">${opts.editing ? lineHtml('', [], li, opts, fmt) : ''}</div>`;
      return;
    }
    let cls = 'line';
    if (!chords.length) cls += ' nochords';
    if (!hasText) cls += ' chordonly';
    if (!chords.length && isSectionLabel(line.text)) cls += ' section';
    html += `<div class="${cls}" data-li="${li}">${lineHtml(line.text, chords, li, opts, fmt)}</div>`;
  });
  return html;
}

function lineHtml(text, chords, li, opts, fmt) {
  const maxPos = chords.length ? chords[chords.length - 1].pos : 0;
  let t = text;
  if (t.length <= maxPos) t = t.padEnd(maxPos + 1, ' ');
  const realLen = text.length;
  if (opts.editing) t = t + ' '.repeat(6); // spazio extra per aggiungere accordi in fondo
  if (!text.trim() && !opts.editing) {
    // riga di soli accordi: niente testo, solo accordi distanziati
    return chords.map((c) => `<span class="u"><span class="c" data-ci="${c.ci}" data-li="${li}">${esc(fmt(c.chord))}</span></span>`).join(' ');
  }

  const byPos = new Map();
  for (const c of chords) {
    if (!byPos.has(c.pos)) byPos.set(c.pos, []);
    byPos.get(c.pos).push(c);
  }
  let out = '';
  const re = /\S+\s*|\s+/g;
  let m;
  while ((m = re.exec(t))) {
    const start = m.index, end = start + m[0].length;
    // punti di taglio all'interno del gruppo (posizioni degli accordi)
    const cuts = [start];
    for (let p = start + 1; p < end; p++) if (byPos.has(p)) cuts.push(p);
    cuts.push(end);
    out += '<span class="grp">';
    for (let k = 0; k < cuts.length - 1; k++) {
      const a = cuts[k], b = cuts[k + 1];
      const here = byPos.get(a) || [];
      const chordHtml = here.map((c) => `<span data-ci="${c.ci}" data-li="${li}" class="c">${esc(fmt(c.chord))}</span>`).join('');
      const seg = t.slice(a, b);
      let lyr;
      if (opts.editing) {
        lyr = '';
        for (let i = 0; i < seg.length; i++) {
          const pos = a + i;
          const ch = seg[i];
          lyr += `<span class="k${pos >= realLen ? ' pad' : ''}" data-p="${pos}" data-li="${li}">${ch === ' ' ? (pos >= realLen ? '·' : ' ') : esc(ch)}</span>`;
        }
      } else {
        lyr = esc(seg);
      }
      out += `<span class="u">${chordHtml ? (here.length > 1 ? `<span class="c">${here.map((c) => `<span data-ci="${c.ci}" data-li="${li}">${esc(fmt(c.chord))}</span>`).join(' ')}</span>` : chordHtml) : '<span class="c"></span>'}<span class="l">${lyr}</span></span>`;
    }
    out += '</span>';
  }
  return out;
}

/**
 * Gli accordi non allargano il testo (sono larghi 0 e "sporgono" a destra);
 * qui si evita solo che due accordi vicini si sovrappongano, spostando il secondo.
 */
export function fixChordOverlaps(root) {
  const range = document.createRange();
  const extent = (el) => { range.selectNodeContents(el); return range.getBoundingClientRect(); };
  for (const line of root.querySelectorAll('.line:not(.chordonly):not(.nochords):not(.blank)')) {
    for (const u of line.querySelectorAll('.u')) u.style.marginLeft = '';
    const gap = parseFloat(getComputedStyle(line).fontSize) * 0.45;
    let prev = null;
    for (const u of line.querySelectorAll('.u')) {
      const c = u.firstElementChild;
      if (!c || !c.textContent) continue;
      let r = extent(c);
      if (prev && Math.abs(r.top - prev.top) < 4 && prev.right + gap > r.left) {
        u.style.marginLeft = (prev.right + gap - r.left).toFixed(1) + 'px';
        r = extent(c);
      }
      prev = r;
    }
  }
}
