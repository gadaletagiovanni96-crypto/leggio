// Pre-elaborazione delle foto per l'OCR: pensata per foto fatte col telefono/iPad
// (illuminazione non uniforme, ombre, leggera sfocatura, carta non bianca).

/** Carica un File/Blob immagine come ImageBitmap (rispettando l'orientamento EXIF). */
export async function loadBitmap(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // Safari più vecchi: passa da <img>
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
}

/** Disegna (ruotata/ritagliata) un'immagine su un canvas. rotation in gradi multipli di 90; crop in frazioni 0..1 */
export function drawTransformed(src, { rotation = 0, crop = null, maxSide = 2600, minSide = 1400 } = {}) {
  const sw = src.width, sh = src.height;
  const c = crop || { x: 0, y: 0, w: 1, h: 1 };
  // il crop è espresso nel sistema dell'immagine già ruotata
  const rot = ((rotation % 360) + 360) % 360;
  const rw = rot % 180 === 0 ? sw : sh;
  const rh = rot % 180 === 0 ? sh : sw;
  const cw = c.w * rw, ch = c.h * rh;
  let scale = Math.min(1, maxSide / Math.max(cw, ch));
  if (Math.min(cw, ch) * scale < minSide) scale = Math.min(2.5, minSide / Math.min(cw, ch));
  if (Math.max(cw, ch) * scale > 4000) scale = 4000 / Math.max(cw, ch);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(cw * scale));
  out.height = Math.max(1, Math.round(ch * scale));
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.scale(scale, scale);
  ctx.translate(-c.x * rw, -c.y * rh);
  // ruota attorno all'origine in modo che l'immagine ruotata stia in [0,rw]x[0,rh]
  if (rot === 90) { ctx.translate(rw, 0); ctx.rotate(Math.PI / 2); }
  else if (rot === 180) { ctx.translate(rw, rh); ctx.rotate(Math.PI); }
  else if (rot === 270) { ctx.translate(0, rh); ctx.rotate(-Math.PI / 2); }
  ctx.drawImage(src, 0, 0);
  return out;
}

/**
 * Migliora un canvas per l'OCR.
 * mode: 'auto' (normalizza illuminazione + contrasto + nitidezza)
 *       'strong' (come auto ma binarizzazione adattiva: per foto scure/sbiadite)
 *       'none' (solo scala di grigi)
 */
export function enhanceForOcr(canvas, mode = 'auto') {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const n = w * h;
  let g = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];

  if (mode !== 'none') {
    // 0) riduzione del rumore (grana del sensore, carta ruvida)
    g = boxBlur(boxBlur(g, w, h, 1), w, h, 1);

    // 1) individua il foglio: ciò che sta fuori (tavolo, mani, ombre nette) viene sbiancato
    const paper = detectPaper(g, w, h);

    // 2) stima dello sfondo (carta) e divisione => toglie ombre e gradienti di luce
    const bg = estimateBackground(g, w, h);
    for (let i = 0; i < n; i++) g[i] = Math.min(255, (g[i] / Math.max(bg[i], 1)) * 255);
    if (paper) applyMask(g, w, h, paper);

    // 3) stiramento del contrasto (percentili calcolati solo sul foglio)
    const [lo, hi] = percentiles(g, 0.005, 0.5);
    const range = Math.max(20, hi - lo);
    for (let i = 0; i < n; i++) {
      const v = ((g[i] - lo) / range) * 255;
      g[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }

    // 4) nitidezza (unsharp mask) per foto un po' sfocate
    const blurred = boxBlur(g, w, h, Math.max(2, Math.round(Math.min(w, h) / 600)));
    for (let i = 0; i < n; i++) {
      const v = g[i] + 0.9 * (g[i] - blurred[i]);
      g[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }

    if (paper) applyMask(g, w, h, paper);
    // binarizza e togli i puntini di rumore (Tesseract scarta gli accordi isolati se attorno c'è "grana")
    if (mode === 'strong') g = sauvola(g, w, h);
    else {
      const t = otsu(g);
      for (let i = 0; i < n; i++) g[i] = g[i] > t ? 255 : 0;
    }
    if (paper) applyMask(g, w, h, paper);
    despeckle(g, w, h, Math.max(3, Math.round(6 * (w * h) / 2.3e6)));
  }

  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const v = g[i];
    d[j] = d[j + 1] = d[j + 2] = v;
    d[j + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Trova il foglio nella foto: la regione chiara più grande (su una griglia ridotta).
 * Restituisce null se tutta l'immagine è già "foglio" (es. scansione o foto ben ritagliata).
 */
function detectPaper(g, w, h) {
  const f = Math.max(4, Math.round(Math.max(w, h) / 160));
  const sw = Math.ceil(w / f), sh = Math.ceil(h / f);
  const mean = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let s = 0, c = 0;
      const y1 = Math.min(h, (y + 1) * f), x1 = Math.min(w, (x + 1) * f);
      for (let yy = y * f; yy < y1; yy += 2) for (let xx = x * f; xx < x1; xx += 2) { s += g[yy * w + xx]; c++; }
      mean[y * sw + x] = s / Math.max(1, c);
    }
  }
  // usa il valore massimo nell'intorno: il testo scuro non deve "bucare" il foglio
  const local = maxFilter(mean, sw, sh, 1);
  // seme: le celle più chiare; poi la regione cresce accettando variazioni graduali
  // (ombre, luce non uniforme) ma fermandosi sui salti netti (bordo del foglio)
  const sortedVals = Float32Array.from(local).sort();
  const seedThr = sortedVals[Math.floor(sortedVals.length * 0.9)];
  const range = sortedVals[sortedVals.length - 1] - sortedVals[0];
  if (range < 40) return null; // immagine uniforme: niente da separare
  const step = Math.max(6, range * 0.07);
  // celle di bordo: forte differenza con almeno un vicino => barriera invalicabile
  const edgeThr = Math.max(10, range * 0.1);
  const edge = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const k = y * sw + x, v = local[k];
    let gmax = 0;
    if (x > 0) gmax = Math.max(gmax, Math.abs(v - local[k - 1]));
    if (x < sw - 1) gmax = Math.max(gmax, Math.abs(v - local[k + 1]));
    if (y > 0) gmax = Math.max(gmax, Math.abs(v - local[k - sw]));
    if (y < sh - 1) gmax = Math.max(gmax, Math.abs(v - local[k + sw]));
    edge[k] = gmax > edgeThr ? 1 : 0;
  }
  const lab = new Int32Array(sw * sh).fill(-1);
  let best = -1, bestSize = 0;
  const stack = [];
  for (let i = 0; i < sw * sh; i++) {
    if (lab[i] !== -1 || local[i] < seedThr || edge[i]) continue;
    let size = 0;
    stack.push(i);
    lab[i] = i;
    while (stack.length) {
      const k = stack.pop();
      size++;
      const x = k % sw, y = (k - x) / sw;
      const nb = [x > 0 ? k - 1 : -1, x < sw - 1 ? k + 1 : -1, y > 0 ? k - sw : -1, y < sh - 1 ? k + sw : -1];
      for (const q of nb) {
        if (q >= 0 && lab[q] === -1 && !edge[q] && local[q] >= local[k] - step) { lab[q] = i; stack.push(q); }
      }
    }
    if (size > bestSize) { bestSize = size; best = i; }
  }
  {
    // il foglio deve essere nettamente più chiaro di ciò che lo circonda
    let sIn = 0, nIn = 0, sOut = 0, nOut = 0;
    for (let i = 0; i < sw * sh; i++) { if (lab[i] === best) { sIn += local[i]; nIn++; } else { sOut += local[i]; nOut++; } }
    if (!nOut || sIn / nIn - sOut / nOut < 30) return null;
  }
  const total = sw * sh;
  if (bestSize < total * 0.12 || bestSize > total * 0.995) return null;
  // maschera: componente + riempimento dei buchi (testo/disegni interni) + piccolo margine
  let mask = new Uint8Array(total);
  for (let i = 0; i < total; i++) mask[i] = lab[i] === best ? 1 : 0;
  mask = fillHoles(mask, sw, sh);
  // niente margine extra: la fascia del bordo (foglio/tavolo) resta fuori, così non crea righe nere
  let x0 = sw, y0 = sh, x1 = 0, y1 = 0;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    if (!mask[y * sw + x]) continue;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { mask, f, sw, sh, bbox: { x: x0 / sw, y: y0 / sh, w: (x1 - x0 + 1) / sw, h: (y1 - y0 + 1) / sh } };
}

function fillHoles(mask, w, h) {
  // tutto ciò che non è raggiungibile dal bordo passando per "fuori foglio" è un buco => foglio
  const outside = new Uint8Array(w * h);
  const stack = [];
  const push = (i) => { if (!mask[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const k = stack.pop();
    const x = k % w, y = (k - x) / w;
    if (x > 0) push(k - 1);
    if (x < w - 1) push(k + 1);
    if (y > 0) push(k - w);
    if (y < h - 1) push(k + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

function applyMask(g, w, h, paper) {
  const { mask, f, sw } = paper;
  for (let y = 0; y < h; y++) {
    const my = Math.floor(y / f) * sw;
    for (let x = 0; x < w; x++) if (!mask[my + Math.floor(x / f)]) g[y * w + x] = 255;
  }
}

/** Rimuove le macchioline nere più piccole di minArea pixel (componenti 8-connesse). */
function despeckle(g, w, h, minArea) {
  const seen = new Uint8Array(w * h);
  const comp = [];
  const stack = [];
  for (let i = 0; i < w * h; i++) {
    if (seen[i] || g[i] !== 0) continue;
    comp.length = 0;
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const k = stack.pop();
      comp.push(k);
      if (comp.length > minArea * 4) {
        // componente grande: basta segnare il resto come visto
        while (stack.length) {
          const q = stack.pop();
          const qx = q % w, qy = (q - qx) / w;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = qx + dx, yy = qy + dy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            const r = yy * w + xx;
            if (!seen[r] && g[r] === 0) { seen[r] = 1; stack.push(r); }
          }
        }
        break;
      }
      const x = k % w, y = (k - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const r = yy * w + xx;
        if (!seen[r] && g[r] === 0) { seen[r] = 1; stack.push(r); }
      }
    }
    if (comp.length < minArea) for (const k of comp) g[k] = 255;
  }
}

function otsu(values) {
  const hist = new Float64Array(256);
  for (const v of values) hist[Math.max(0, Math.min(255, v | 0))]++;
  const total = values.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = -1, thr = null;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

/** Suggerisce il ritaglio sul foglio (frazioni 0..1) per un canvas di anteprima. */
export function suggestCrop(canvas) {
  const w = canvas.width, h = canvas.height;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  const p = detectPaper(g, w, h);
  if (!p) return null;
  const m = 0.01;
  const b = p.bbox;
  const x = Math.max(0, b.x - m), y = Math.max(0, b.y - m);
  return { x, y, w: Math.min(1 - x, b.w + 2 * m), h: Math.min(1 - y, b.h + 2 * m) };
}

function percentiles(arr, pLo, pHi) {
  // ignora i pixel bianchi puri (zone mascherate fuori dal foglio)
  const hist = new Uint32Array(256);
  let tot = 0;
  for (let i = 0; i < arr.length; i++) { const v = arr[i] | 0; if (v < 255) { hist[v]++; tot++; } }
  if (!tot) return [0, 255];
  let acc = 0, lo = 0, hi = 255;
  let foundLo = false;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (!foundLo && acc >= tot * pLo) { lo = v; foundLo = true; }
    if (acc >= tot * pHi) { hi = v; break; }
  }
  return [lo, hi];
}

/** Sfondo = massimo locale (la carta è chiara) su immagine ridotta, poi sfocato e riportato a piena risoluzione. */
function estimateBackground(g, w, h) {
  const f = Math.max(4, Math.round(Math.min(w, h) / 120));
  const sw = Math.ceil(w / f), sh = Math.ceil(h / f);
  let small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      // massimo del blocco (ignorando i pixel scuri del testo)
      let m = 0;
      const y1 = Math.min(h, (y + 1) * f), x1 = Math.min(w, (x + 1) * f);
      for (let yy = y * f; yy < y1; yy += 2) {
        const row = yy * w;
        for (let xx = x * f; xx < x1; xx += 2) if (g[row + xx] > m) m = g[row + xx];
      }
      small[y * sw + x] = m;
    }
  }
  small = maxFilter(small, sw, sh, 2);
  small = boxBlur(small, sw, sh, 3);
  // upsample bilineare
  const bg = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1, Math.max(0, y / f - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1, Math.max(0, x / f - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const a = small[y0 * sw + x0], b = small[y0 * sw + x1];
      const c = small[y1 * sw + x0], e = small[y1 * sw + x1];
      bg[y * w + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
    }
  }
  return bg;
}

function maxFilter(a, w, h, r) {
  const out = new Float32Array(a.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) {
        for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) {
          const v = a[yy * w + xx];
          if (v > m) m = v;
        }
      }
      out[y * w + x] = m;
    }
  }
  return out;
}

/** Sfocatura a box separabile, raggio r */
function boxBlur(a, w, h, r) {
  const tmp = new Float32Array(a.length);
  const out = new Float32Array(a.length);
  const win = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = 0;
    for (let x = -r; x <= r; x++) s += a[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s / win;
      s += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / win;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Binarizzazione adattiva di Sauvola con immagini integrali. */
function sauvola(g, w, h) {
  const r = Math.max(8, Math.round(Math.min(w, h) / 60));
  const k = 0.2, R = 128;
  const W = w + 1;
  const I = new Float64Array(W * (h + 1));
  const I2 = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let s = 0, s2 = 0;
    for (let x = 0; x < w; x++) {
      const v = g[y * w + x];
      s += v; s2 += v * v;
      I[(y + 1) * W + x + 1] = I[y * W + x + 1] + s;
      I2[(y + 1) * W + x + 1] = I2[y * W + x + 1] + s2;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const ya = Math.max(0, y - r), yb = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - r), xb = Math.min(w, x + r + 1);
      const cnt = (yb - ya) * (xb - xa);
      const s = I[yb * W + xb] - I[ya * W + xb] - I[yb * W + xa] + I[ya * W + xa];
      const s2 = I2[yb * W + xb] - I2[ya * W + xb] - I2[yb * W + xa] + I2[ya * W + xa];
      const mean = s / cnt;
      const sd = Math.sqrt(Math.max(0, s2 / cnt - mean * mean));
      const t = mean * (1 + k * (sd / R - 1));
      out[y * w + x] = g[y * w + x] > t ? 255 : 0;
    }
  }
  return out;
}
