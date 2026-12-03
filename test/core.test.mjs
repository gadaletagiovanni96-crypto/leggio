import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseChord, transposeChordString, classifyTokens, fixChordToken, detectKey, keyMajorOf, diatonicChords } from '../public/js/chords.js';
import { parseChordPro, serializeChordPro, fromChordsOverLyrics, toChordsOverLyrics, fromLayoutWords, extractMeta, joinFragments } from '../public/js/song.js';

const tr = (c, shift, extra = {}) => {
  const key = detectKey([c]);
  return transposeChordString(c, { shift, keyMajor: keyMajorOf(key, shift), ...extra });
};

test('riconosce accordi anglosassoni e italiani', () => {
  for (const c of ['C', 'Am', 'F#m7', 'Bb', 'Gsus4', 'Cmaj7', 'D/F#', 'Esus2', 'A7(b9)', 'Do', 'Rem', 'Sol7', 'La-', 'Mib', 'Fa#m', 'SOL', 'Si7', 'Cadd9', 'Bdim', 'E+']) {
    assert.ok(parseChord(c), c);
  }
  for (const w of ['Ciao', 'amore', 'Mia', 'Sole', 'La la', 'Dove', 'Hm', 'e', 'Anna']) {
    assert.equal(parseChord(w), null, w);
  }
});

test('trasposizione', () => {
  assert.equal(tr('C', 2), 'D');
  assert.equal(tr('Am', 3), 'Cm');
  assert.equal(tr('G', 3), 'Bb');
  assert.equal(tr('D/F#', 2), 'E/G#');
  assert.equal(tr('Do', 2), 'Re');
  assert.equal(tr('Lam7', 1), 'Sibm7');
  assert.equal(tr('Sol', -2), 'Fa');
  assert.equal(transposeChordString('C', { shift: 0, notation: 'ita' }), 'Do');
  assert.equal(transposeChordString('Rem', { shift: 0, notation: 'anglo' }), 'Dm');
  assert.equal(tr('Bb', 0), 'Bb');
  assert.equal(tr('C', 6, { accidentals: 'flat' }), 'Gb');
});

test('chiave e accordi diatonici', () => {
  const k = detectKey(['Am', 'G', 'Am']);
  assert.equal(k.minor, true);
  assert.deepEqual(diatonicChords({ root: 7, minor: false }, 0, 'anglo', 'auto').slice(0, 6), ['G', 'Am', 'Bm', 'C', 'D', 'D7']);
});

test('classificazione righe', () => {
  assert.ok(classifyTokens(['C', 'G', 'Am', 'F']));
  assert.ok(classifyTokens(['Do', 'Sol', 'Lam', 'Fa', '(x2)']));
  assert.ok(!classifyTokens(['La', 'mia', 'vita']));
  assert.ok(!classifyTokens(['E', 'la', 'notte']));
  assert.ok(!classifyTokens(['e', 'a']));
  // OCR rumoroso
  assert.ok(classifyTokens(['Arn', 'G', '6', 'Em']));
  assert.equal(fixChordToken('Arn'), 'Am');
});

test('accordi sopra testo <-> ChordPro', () => {
  const src = 'Strofa:\nC        G         Am\nQuesta è la mia canzone\n\nF   G\n\nDo      Sol\nCiao amore';
  const lines = fromChordsOverLyrics(src);
  assert.equal(lines[0].text, 'Strofa:');
  assert.deepEqual(lines[1].chords, [{ pos: 0, chord: 'C' }, { pos: 9, chord: 'G' }, { pos: 19, chord: 'Am' }]);
  assert.equal(lines[1].text, 'Questa è la mia canzone');
  assert.equal(lines[3].text, '');
  assert.deepEqual(lines[3].chords.map((c) => c.chord), ['F', 'G']);
  const cp = serializeChordPro(lines);
  assert.match(cp, /\[C\]Questa è \[G\]la mia can\[Am\]zone/);
  const back = parseChordPro(cp).lines;
  assert.deepEqual(back, lines);
  assert.equal(toChordsOverLyrics(back), src);
});

test('layout (PDF/OCR) -> righe', () => {
  const cw = 10;
  const W = (text, col, row) => ({ text, x0: 50 + col * cw, x1: 50 + (col + text.length) * cw, y0: row * 24, y1: row * 24 + 16 });
  const words = [
    W('C', 0, 0), W('G', 9, 0), W('Arn', 19, 0),
    W('Questa', 0, 1), W('è', 7, 1), W('la', 9, 1), W('mia', 12, 1), W('canzone', 16, 1),
    W('Seconda', 0, 3), W('riga', 8, 3),
  ];
  const lines = fromLayoutWords(words);
  assert.equal(lines[0].text, 'Questa è la mia canzone');
  assert.deepEqual(lines[0].chords, [{ pos: 0, chord: 'C' }, { pos: 9, chord: 'G' }, { pos: 19, chord: 'Am' }]);
  assert.equal(lines[1].text, '');
  assert.equal(lines[2].text, 'Seconda riga');
});

test('correzioni OCR tolleranti ma non su righe di testo', () => {
  assert.ok(classifyTokens(['Fa', 'Sol?']));
  assert.ok(classifyTokens(['Re-', 'sol', 'Do']));
  assert.ok(!classifyTokens(['la', 'la', 'la']));
  assert.ok(!classifyTokens(['e', 'mi', 'sa']));
});

test('diesis, bemolle, diminuiti, settime e settime+', () => {
  const ok = ['F#', 'F#m', 'F#m7', 'C#7', 'Bb', 'Bbmaj7', 'Ebm', 'Ab7', 'Bdim', 'Bdim7', 'B°', 'B°7', 'Bm7b5', 'Bø',
    'C7+', 'Caug', 'C+', 'C7#9', 'C7b9', 'Cmaj7', 'CM7', 'CΔ7', 'G7sus4', 'Dm7/C', 'E7(#9)',
    'Fa#', 'Fa#m', 'Do#m7', 'Sib', 'Sib7', 'Mib', 'Lab', 'Reb', 'Solb', 'Sol#dim', 'Sidim', 'Si°', 'Do7+', 'Fa7+', 'Re-7', 'Mi7(9)', 'Sol7/Si', 'La-/Do'];
  for (const c of ok) assert.ok(parseChord(c), c);
  // alterazioni corrette nella trasposizione
  assert.equal(tr('F#m', 1), 'Gm');
  assert.equal(tr('Bb', 2), 'C');
  assert.equal(tr('Sib', 2), 'Do');
  assert.equal(tr('Fa#m', -1), 'Fam');
  assert.equal(tr('C#7', 1), 'D7');
  assert.equal(tr('Bdim', 1), 'Cdim');
  assert.equal(tr('B°7', 2), 'Db°7'); // tonalità Db (5 bemolle) preferita a C# (7 diesis)
  assert.equal(tr('Do7+', 2), 'Re7+');
  assert.equal(tr('Mib', 0), 'Mib');
  assert.equal(tr('Lab', 2), 'Sib');
  assert.equal(tr('Sol#dim', 0), 'Sol#dim');
  assert.equal(tr('Bm7b5', 3), 'Dm7b5');
  assert.equal(tr('E7(#9)', -2), 'D7(#9)');
  // conversione di notazione: 7+ <-> maj7
  assert.equal(transposeChordString('Do7+', { notation: 'anglo' }), 'Cmaj7');
  assert.equal(transposeChordString('Cmaj7', { notation: 'ita' }), 'Do7+');
  assert.equal(transposeChordString('Re-', { notation: 'anglo' }), 'Dm');
  assert.equal(transposeChordString('Sib', { notation: 'anglo' }), 'Bb');
  assert.equal(transposeChordString('F#m', { notation: 'ita' }), 'Fa#m');
  // grafia diesis/bemolle scelta in base alla tonalità di arrivo
  assert.equal(tr('A', 1), 'Bb');           // Bb maggiore usa i bemolle
  assert.equal(tr('E', 2), 'F#');           // F# maggiore usa i diesis
  assert.equal(tr('Dm', 3), 'Fm');
  assert.equal(transposeChordString('A', { shift: 1, accidentals: 'sharp' }), 'A#');
});

test('OCR: alterazioni lette male e estensioni staccate', () => {
  assert.equal(fixChordToken('Fasm?', true), 'Fa#m7');
  assert.equal(fixChordToken('Dosdim', true), 'Do#dim');
  assert.equal(fixChordToken('Do7*', true), 'Do7+');
  assert.equal(fixChordToken('Bo', true), 'B°');
  const lines = fromChordsOverLyrics('Bbmaj7   E7 (#9)\nanche quando');
  assert.deepEqual(lines[0].chords.map((c) => c.chord), ['Bbmaj7', 'E7(#9)']);
});

test('layout a due colonne con titolo', () => {
  const cw = 10;
  const W = (text, col, row) => ({ text, x0: 40 + col * cw, x1: 40 + (col + text.length) * cw, y0: row * 24, y1: row * 24 + 16 });
  const words = [W('Titolo', 40, 0), W('centrato', 47, 0)];
  const left = [['C', 'G'], ['uno', 'due'], ['Am', 'F'], ['tre', 'quattro'], ['C', 'G'], ['cinque', 'sei']];
  const right = [['F', 'C'], ['sette', 'otto'], ['Dm', 'G'], ['nove', 'dieci'], ['E', 'Am'], ['undici', 'dodici']];
  left.forEach((r, i) => { words.push(W(r[0], 0, i + 2), W(r[1], 8, i + 2)); });
  right.forEach((r, i) => { words.push(W(r[0], 50, i + 2), W(r[1], 58, i + 2)); });
  const lines = fromLayoutWords(words);
  const texts = lines.map((l) => l.text.replace(/\s+/g, ' ')).filter(Boolean);
  assert.deepEqual(texts, ['Titolo centrato', 'uno due', 'tre quattro', 'cinque sei', 'sette otto', 'nove dieci', 'undici dodici']);
  assert.deepEqual(lines.find((l) => l.text.startsWith('sette')).chords.map((c) => c.chord), ['F', 'C']);
});

test('deduzione della tonalità', () => {
  const k = (arr) => { const r = detectKey(arr); return r.root + (r.minor ? 'm' : ''); };
  assert.equal(k(['C', 'G', 'Am', 'F']), '0');
  assert.equal(k(['Am', 'G', 'F', 'C', 'Do7+']), '0');       // finisce sulla tonica maggiore
  assert.equal(k(['Am', 'Dm', 'E7', 'Am']), '9m');
  assert.equal(k(['Mim', 'Do', 'Sol', 'Re', 'Mim']), '4m');
  assert.equal(k(['D', 'A', 'Bm', 'G']), '2');
  assert.equal(k(['Fa', 'Sib', 'Do7', 'Fa']), '5');
});

test('PDF in maiuscoletto: accordi spezzati, parentesi, titolo e autore', () => {
  const lines = fromChordsOverLyrics('LA- 7/SOL   RE 4/7\nSento il vento che');
  assert.deepEqual(lines[0].chords.map((c) => c.chord), ['La-7/Sol', 'Re4/7']);
  assert.equal(parseChord('DO)'), null);
  const m = extractMeta([
    { text: '“A BRACCIA APERTE”', chords: [] },
    { text: '(Testo e musica: Emanuele Fossi)', chords: [] },
    { text: '', chords: [] },
    { text: 'Sento il vento', chords: [{ pos: 0, chord: 'Sol' }] },
  ]);
  assert.equal(m.title, 'A braccia aperte');
  assert.equal(m.artist, 'Emanuele Fossi');
  assert.equal(m.lines.length, 1);
});

test('PDF con grassetto finto: testo doppio non raddoppia i trattini', () => {
  const W = (text, x0, x1, y0 = 100) => ({ text, x0, x1, y0, y1: y0 + 10 });
  const out = joinFragments([W('SI', 50, 60), W('-', 60, 63), W('-', 60.4, 63.4), W('SOL', 10, 25), W('SOL', 10.4, 25.4)]);
  assert.deepEqual(out.map((w) => w.text).sort(), ['SI-', 'SOL']);
  assert.equal(fixChordToken('SI--'), 'SI-');
  const lines = fromChordsOverLyrics('SOL LA       RE   SI--\nBenedetto Signore, benedetto il tuo nome');
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].chords.map((c) => c.chord), ['Sol', 'La', 'Re', 'Si-']);
});

test('trattini speciali di Word negli accordi', () => {
  for (const t of ['SI-‐', 'SI‑', 'SI-­', 'SI–', 'SI--']) assert.equal(fixChordToken(t), 'SI-', JSON.stringify(t));
  const lines = fromChordsOverLyrics('SOL  LA       RE   SI‑‐\nBenedetto Signore, benedetto il tuo nome');
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].chords.map((c) => c.chord), ['Sol', 'La', 'Re', 'Si-']);
});

test('riga di accordi con indicazione "(Bridge:Si La ...)"', () => {
  const lines = fromChordsOverLyrics('Re9   La9      Mi Do#- La Mi (Bridge:Si La Mi Re La Si)\nio sarò con te dovunque andrai.');
  assert.equal(lines[0].text, 'io sarò con te dovunque andrai.');
  assert.deepEqual(lines[0].chords.map((c) => c.chord), ['Re9', 'La9', 'Mi', 'Do#-', 'La', 'Mi']);
  assert.equal(lines[1].text, 'Bridge:');
  assert.deepEqual(lines[2].chords.map((c) => c.chord), ['Si', 'La', 'Mi', 'Re', 'La', 'Si']);
  assert.equal(lines[2].text, '');
  // anche dal PDF (parole con coordinate)
  const W = (text, x0, y0) => ({ text, x0, x1: x0 + text.length * 6, y0, y1: y0 + 11 });
  const row = 'Re9 La9 Mi Do#- La Mi (Bridge:Si La Mi Re La Si)'.split(' ').map((t, i) => W(t, 10 + i * 40, 100));
  const lyr = []; let x = 10; for (const t of 'io sarò con te dovunque andrai.'.split(' ')) { lyr.push(W(t, x, 115)); x += (t.length + 1) * 6; }
  const L = fromLayoutWords([...row, ...lyr]);
  assert.deepEqual(L.map((l) => l.text), ['io sarò con te dovunque andrai.', 'Bridge:', '']);
  assert.deepEqual(L[0].chords.map((c) => c.chord), ['Re9', 'La9', 'Mi', 'Do#-', 'La', 'Mi']);
  assert.deepEqual(L[2].chords.map((c) => c.chord), ['Si', 'La', 'Mi', 'Re', 'La', 'Si']);
  // il testo normale con i due punti non viene toccato
  assert.equal(fromChordsOverLyrics('Nota: suonare piano la strofa')[0].chords.length, 0);
});
