// Importazione: PDF (testo o scansione), immagini/foto (OCR), file di testo.
import { fromLayoutWords, fromChordsOverLyrics, looksLikeChordPro, parseChordPro } from './song.js';
import { loadBitmap, drawTransformed, enhanceForOcr } from './imaging.js';

const abs = (p) => new URL(p, location.href).href;

// ---------------------------------------------------------------- PDF
let pdfjsPromise = null;
function getPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('/vendor/pdfjs/pdf.min.mjs').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = abs('/vendor/pdfjs/pdf.worker.min.mjs');
      return lib;
    });
  }
  return pdfjsPromise;
}

export async function openPdf(file) {
  const pdfjs = await getPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  return pdfjs.getDocument({
    data,
    cMapUrl: abs('/vendor/pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: abs('/vendor/pdfjs/standard_fonts/'),
    isEvalSupported: false,
  }).promise;
}

/** Parole con coordinate dalla pagina PDF (solo se il PDF contiene testo vero). */
async function pdfPageWords(page) {
  const viewport = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const words = [];
  for (const item of tc.items) {
    if (!item.str || !item.str.trim()) continue;
    const [a, b, , d, e, f] = item.transform;
    const fontH = Math.hypot(c0(b), c0(d)) || Math.abs(a) || 10;
    const x = e;
    const yTop = viewport.height - f - fontH * 0.8; // y verso il basso
    const totalW = item.width || item.str.length * fontH * 0.5;
    const cw = totalW / item.str.length;
    const re = /\S+/g;
    let m;
    while ((m = re.exec(item.str))) {
      words.push({
        text: m[0],
        x0: x + m.index * cw,
        x1: x + (m.index + m[0].length) * cw,
        y0: yTop,
        y1: yTop + fontH,
      });
    }
  }
  return joinFragments(words);
}

/**
 * Molti PDF (es. Word con maiuscoletto, pedici, grassetti) spezzano una parola in più pezzi:
 * "S" + "OL", "B" + "RACCIA", "7" + "/SOL". Si riuniscono i pezzi attaccati sulla stessa riga.
 */
function joinFragments(words) {
  const sorted = [...words].sort((a, b) => a.x0 - b.x0);
  const out = [];
  for (const w of sorted) {
    const h = w.y1 - w.y0;
    let best = null;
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
const c0 = (v) => v || 0;

export async function renderPdfPage(page, scale = 2.5) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  return canvas;
}

// ---------------------------------------------------------------- OCR
let workerPromise = null;
let progressCb = null;

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      if (!window.Tesseract) {
        await new Promise((res, rej) => {
          const s = document.createElement('script');
          s.src = '/vendor/tesseract/tesseract.min.js';
          s.onload = res;
          s.onerror = () => rej(new Error('Impossibile caricare il motore OCR'));
          document.head.appendChild(s);
        });
      }
      const worker = await window.Tesseract.createWorker(['ita', 'eng'], 1, {
        workerPath: abs('/vendor/tesseract/worker.min.js'),
        corePath: abs('/vendor/tesseract-core/'),
        langPath: abs('/vendor/tessdata'),
        workerBlobURL: false,
        logger: (m) => progressCb && progressCb(m),
      });
      await worker.setParameters({ preserve_interword_spaces: '1' });
      return worker;
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

/** Scarica e inizializza il motore OCR (così poi funziona offline). */
export async function warmUpOcr() {
  await getWorker();
}

/**
 * OCR di un canvas già pre-elaborato. Restituisce parole con coordinate,
 * corrette per l'inclinazione della foto.
 */
async function ocrWords(canvas, { psm = '3', onProgress } = {}) {
  progressCb = onProgress;
  const worker = await getWorker();
  await worker.setParameters({ tessedit_pageseg_mode: psm });
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
  progressCb = null;
  const words = [];
  const slopes = [];
  for (const block of data.blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        const bl = line.baseline;
        if (bl && bl.x1 - bl.x0 > canvas.width * 0.15) slopes.push((bl.y1 - bl.y0) / (bl.x1 - bl.x0));
        for (const w of line.words || []) {
          const text = (w.text || '').trim();
          if (!text) continue;
          // scarta rumore: parole senza lettere/numeri con bassa confidenza
          if (!/[\p{L}\p{N}|#]/u.test(text)) continue;
          if (w.confidence < 15 && text.length > 2) continue;
          words.push({ text, conf: w.confidence, ...w.bbox });
        }
      }
    }
  }
  // Correzione inclinazione: raddrizza le coordinate Y in base alla pendenza mediana delle righe
  slopes.sort((a, b) => a - b);
  const slope = slopes.length ? slopes[Math.floor(slopes.length / 2)] : 0;
  if (Math.abs(slope) > 0.003) {
    for (const w of words) {
      const cx = (w.x0 + w.x1) / 2;
      w.y0 -= cx * slope;
      w.y1 -= cx * slope;
    }
  }
  return words;
}

/**
 * Riconosce una pagina-immagine. Prova prima con la pre-elaborazione "auto";
 * se il risultato è scarso riprova con binarizzazione adattiva e segmentazione "sparse".
 */
async function recognizeCanvas(srcCanvas, { mode = 'auto', onProgress } = {}) {
  const attempts = mode === 'auto'
    ? [{ enh: 'auto', psm: '3' }, { enh: 'strong', psm: '11' }]
    : [{ enh: mode, psm: mode === 'strong' ? '11' : '3' }];
  let best = null;
  for (let i = 0; i < attempts.length; i++) {
    const a = attempts[i];
    const c = document.createElement('canvas');
    c.width = srcCanvas.width;
    c.height = srcCanvas.height;
    c.getContext('2d').drawImage(srcCanvas, 0, 0);
    enhanceForOcr(c, a.enh);
    const words = await ocrWords(c, {
      psm: a.psm,
      onProgress: (m) => onProgress && onProgress({ ...m, attempt: i + 1, attempts: attempts.length }),
    });
    const score = qualityScore(words);
    if (!best || score > best.score) best = { words, score };
    if (score > 80) break; // risultato già buono
  }
  return best ? best.words : [];
}

function qualityScore(words) {
  if (!words.length) return 0;
  const conf = words.reduce((s, w) => s + (w.conf || 0), 0) / words.length;
  return conf * Math.min(1, words.length / 20);
}

// ---------------------------------------------------------------- API pubblica

/**
 * items: array di { file, rotation?, crop? }
 * Restituisce { lines, source } con le righe del brano.
 */
export async function importFiles(items, { onStatus, mode = 'auto' } = {}) {
  const all = [];
  let pageNo = 0;
  const pushLines = (lines) => {
    if (all.length && lines.length) all.push({ text: '', chords: [] });
    all.push(...lines);
  };
  for (const item of items) {
    const file = item.file;
    const name = (file.name || '').toLowerCase();
    const type = file.type || '';
    if (type === 'application/pdf' || name.endsWith('.pdf')) {
      onStatus && onStatus('Apro il PDF…', 0);
      const pdf = await openPdf(file);
      for (let p = 1; p <= pdf.numPages; p++) {
        pageNo++;
        const page = await pdf.getPage(p);
        const words = await pdfPageWords(page);
        const chars = words.reduce((s, w) => s + w.text.length, 0);
        if (chars > 30) {
          onStatus && onStatus(`Leggo il testo della pagina ${p}/${pdf.numPages}…`, p / pdf.numPages);
          pushLines(fromLayoutWords(words));
        } else {
          // PDF scansionato: OCR della pagina
          const canvas = await renderPdfPage(page, 2.5);
          const words2 = await recognizeCanvas(canvas, {
            mode,
            onProgress: (m) => onStatus && onStatus(ocrLabel(m, `pagina ${p}/${pdf.numPages}`), m.progress),
          });
          pushLines(fromLayoutWords(words2));
        }
      }
    } else if (type.startsWith('image/') || /\.(jpe?g|png|heic|heif|webp|gif|bmp|tiff?)$/.test(name)) {
      pageNo++;
      onStatus && onStatus('Preparo la foto…', 0);
      const bmp = await loadBitmap(file);
      const canvas = drawTransformed(bmp, { rotation: item.rotation || 0, crop: item.crop || null });
      const words = await recognizeCanvas(canvas, {
        mode,
        onProgress: (m) => onStatus && onStatus(ocrLabel(m, items.length > 1 ? `foto ${pageNo}/${items.length}` : 'foto'), m.progress),
      });
      pushLines(fromLayoutWords(words));
    } else {
      const text = await file.text();
      pushLines(textToLines(text).lines);
    }
  }
  return { lines: all };
}

export function textToLines(text) {
  if (looksLikeChordPro(text)) return parseChordPro(text);
  return { meta: {}, lines: fromChordsOverLyrics(text) };
}

function ocrLabel(m, what) {
  const tries = m.attempts > 1 && m.attempt > 1 ? ' (secondo tentativo, foto difficile)' : '';
  switch (m.status) {
    case 'loading tesseract core': return 'Carico il motore di riconoscimento…';
    case 'loading language traineddata': return 'Carico il dizionario…';
    case 'initializing api':
    case 'initializing tesseract': return 'Avvio il riconoscimento…';
    case 'recognizing text': return `Riconosco gli accordi nella ${what}${tries}…`;
    default: return `Elaboro la ${what}${tries}…`;
  }
}

