// Prepoznavanje besedila na sliki računa, v celoti na napravi. Slika ne zapusti naprave.
// Glavni bralnik: PaddleOCR (odprta koda, ONNX). Ob prvi uporabi se naloži (~27 MB), nato ostane v predpomnilniku.
// Rezerva: Tesseract (~5 MB), če se Paddle ne naloži (npr. prvič brez povezave ali star brskalnik).

import { recognize } from './paddle.js';

const CDN = 'https://cdn.jsdelivr.net/npm';

// ---------- Paddle ----------
const ORT = `${CDN}/onnxruntime-web@1.22.0/dist/`;
const ORT_SRI = 'sha384-epp8GDQUoLKx5qHa6SoDHKv7fSHILsEYk4uEsHdPRBztXEIVWCe/lhhrQJUBMZcf';
const MODELS = `${CDN}/@gutenye/ocr-models@1.4.2/assets/`;
// Datoteke modelov preverim po odtisu, ker jih ne naložim kot <script> (tam to naredi integrity).
const FILES = {
  det: ['ch_PP-OCRv4_det_infer.onnx', '30a86f5731181461d08021402766601e4302a9b9b9666be8aff402696339cdff'],
  rec: ['ch_PP-OCRv4_rec_infer.onnx', '06b3e6af6c59a1ba5d53790ed8c2e4b2de389870b6cf5a97f349f3412cb269c0'],
  dict: ['ppocr_keys_v1.txt', '28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7'],
};
export const MODEL_CACHE = 'ocr-paddle-v1'; // sw.js ga ob posodobitvi ne briše

function loadScript(src, integrity) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.integrity = integrity;
    s.crossOrigin = 'anonymous';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Bralnika ni bilo mogoče naložiti. Si povezan na internet?'));
    document.head.append(s);
  });
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

/** Datoteka modela iz predpomnilnika ali s CDN-ja; preveri odtis, šele nato shrani. */
async function modelFile([name, sha], onBytes) {
  const url = MODELS + name;
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch { /* brez Cache API (zasebno okno): vsakič s strežnika */ }
  const hit = await cache?.match(url);
  if (hit) return hit.arrayBuffer();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Model ni dosegljiv (${res.status}).`);
  const buf = await res.arrayBuffer();
  onBytes(buf.byteLength);
  if (hex(await crypto.subtle.digest('SHA-256', buf)) !== sha) throw new Error('Prenesen model je poškodovan.');
  await cache?.put(url, new Response(buf.slice(0)));
  return buf;
}

let paddle = null;
function loadPaddle(onProgress) {
  paddle ??= (async () => {
    if (!window.ort) await loadScript(`${ORT}ort.wasm.min.js`, ORT_SRI);
    const ort = window.ort;
    ort.env.wasm.wasmPaths = ORT;
    ort.env.wasm.numThreads = 1; // GitHub Pages nima izolacije (SharedArrayBuffer), več niti ne bi delovalo
    let got = 0;
    const total = 4.7e6 + 10.8e6;
    const tick = n => { got += n; onProgress(Math.min(1, got / total)); };
    const [det, rec, dict] = await Promise.all([modelFile(FILES.det, tick), modelFile(FILES.rec, tick), modelFile(FILES.dict, () => {})]);
    const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    return {
      ort,
      sessions: { det: await ort.InferenceSession.create(new Uint8Array(det), opts), rec: await ort.InferenceSession.create(new Uint8Array(rec), opts) },
      dict: [...new TextDecoder().decode(dict).split('\n'), ' '],
    };
  })();
  paddle.catch(() => { paddle = null; }); // naslednjič poskusi znova
  return paddle;
}

// ---------- Tesseract (rezerva) ----------
const TESS = '5.1.1';
const TESS_SRI = 'sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F';

async function readTesseract(canvas, onProgress, score) {
  if (!window.Tesseract) await loadScript(`${CDN}/tesseract.js@${TESS}/dist/tesseract.min.js`, TESS_SRI);
  let pass = 0;
  const worker = await window.Tesseract.createWorker('slv', 1, {
    workerPath: `${CDN}/tesseract.js@${TESS}/dist/worker.min.js`,
    corePath: `${CDN}/tesseract.js-core@${TESS}`,
    langPath: `${CDN}/@tesseract.js-data/slv@1.0.0/4.0.0_best_int`,
    logger: m => { if (m.status === 'recognizing text') onProgress((pass + m.progress) / 2, 'Berem račun (rezervni bralnik) …'); },
  });
  try {
    // 4 = en stolpec besedila različnih velikosti (tipičen račun), 6 = en enoten blok.
    let best = null;
    for (const mode of ['4', '6']) {
      await worker.setParameters({ tessedit_pageseg_mode: mode, preserve_interword_spaces: '1' });
      const { data } = await worker.recognize(grayscale(canvas));
      const s = score(data.text);
      if (!best || s > best.s) best = { text: data.text, s };
      if (best.s >= 2) break;
      pass++;
    }
    return best.text;
  } finally {
    await worker.terminate();
  }
}

/** Sivine s kontrastom za Tesseract (Paddle bere barvno sliko). */
function grayscale(src) {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0);
  const px = ctx.getImageData(0, 0, c.width, c.height);
  const d = px.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = (g - 128) * 1.4 + 128;
  }
  ctx.putImageData(px, 0, 0);
  return c;
}

// ---------- Priprava slike ----------
const MAX_SIDE = 2000; // dovolj za drobne črke na računu, pa še obvladljivo za pomnilnik telefona

/**
 * Odpre fotografijo že pomanjšano (manj pomnilnika na telefonu, kjer 12 MP slika lahko odpove)
 * in upošteva zasuk iz EXIF. Če createImageBitmap ne gre (starejši Safari), prek <img>.
 */
async function decode(file) {
  try {
    const full = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const s = Math.min(1, MAX_SIDE / Math.max(full.width, full.height));
    if (s === 1) return full;
    const small = await createImageBitmap(full, { resizeWidth: Math.round(full.width * s), resizeHeight: Math.round(full.height * s), resizeQuality: 'high' });
    full.close();
    return small;
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const el = new Image();
      el.src = url;
      await el.decode();
      return el;
    } catch {
      throw new Error('Slike ni bilo mogoče odpreti. Poskusi s fotografijo JPG ali PNG.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** Platno z enako ali manjšo sliko (najdaljša stranica ≤ MAX_SIDE). */
function toCanvas(img) {
  const w0 = img.width ?? img.naturalWidth, h0 = img.height ?? img.naturalHeight;
  const s = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * s);
  c.height = Math.round(h0 * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  img.close?.();
  return c;
}

/**
 * Obreže belo stran okoli računa (skeniran PDF: račun je ozek trak na strani A4).
 * Fotografije na temni podlagi pusti, ker tam »belo« ni ozadje.
 */
export function cropToContent(canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const dark = (x, y) => { const i = (y * w + x) * 4; return d[i] + d[i + 1] + d[i + 2] < 3 * 150; };
  let x0 = w, x1 = -1, y0 = h, y1 = -1;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    if (!dark(x, y)) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0 || (x1 - x0) * (y1 - y0) > 0.8 * w * h) return canvas;
  const m = 20;
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(w, x1 + m); y1 = Math.min(h, y1 + m);
  const c = document.createElement('canvas');
  c.width = x1 - x0;
  c.height = y1 - y0;
  c.getContext('2d').drawImage(canvas, x0, y0, c.width, c.height, 0, 0, c.width, c.height);
  return toCanvas(c);
}

/**
 * Prebere besedilo s fotografije ali platna (stran PDF-ja). `onProgress(delež 0–1, opis)`.
 * `score(text)`: kako dobro je branje (2 = postavke se ujemajo z vsoto); rabi ga samo rezervni bralnik.
 * Vrne { text, engine: 'paddle' | 'tesseract', fallbackReason? }.
 */
export async function readReceipt(file, onProgress = () => {}, score = () => 2) {
  onProgress(0, 'Pripravljam sliko …');
  const canvas = file instanceof HTMLCanvasElement ? file : toCanvas(await decode(file));
  let reason;
  try {
    const p = await loadPaddle(f => onProgress(0.3 * f, f < 1 ? 'Nalagam bralnik (samo prvič, ~27 MB) …' : 'Pripravljam bralnik …'));
    onProgress(0.3, 'Berem račun …');
    const img = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
    const text = await recognize(p.ort, p.sessions, p.dict, img, f => onProgress(0.3 + 0.7 * f, 'Berem račun …'));
    return { text, engine: 'paddle' };
  } catch (err) {
    console.warn('Paddle ni uspel, uporabim Tesseract:', err);
    reason = err?.message ?? String(err);
  }
  const text = await readTesseract(canvas, f => onProgress(f, 'Berem račun (rezervni bralnik) …'), score);
  return { text, engine: 'tesseract', fallbackReason: reason };
}
