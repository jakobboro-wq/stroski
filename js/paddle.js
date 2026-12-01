// Branje besedila s PaddleOCR (PP-OCRv4, ONNX), brez DOM: teče v brskalniku (onnxruntime-web) in v Node (testi).
// Dva modela: iskanje (kje je besedilo) in branje (kaj piše v vsaki vrstici).
// Iskanje obrisov je tukaj napisano na roke (povezana območja + zasuk po glavni osi), da ni treba nalagati OpenCV.

const DET_WIDTH = 1600;   // širina slike za iskanje; ožji računi so ostrejši, širši počasnejši
const DET_MAX_PX = 1600 * 2560; // zgornja meja točk (pomnilnik telefona)
const DET_THRESH = 0.3;   // verjetnost, nad katero je točka del besedila
const BOX_THRESH = 0.5;   // povprečna verjetnost območja, da ga upoštevam
const UNCLIP = 1.6;       // za koliko razširim najdeno območje (model ga vrne ožjega od črk)
const MIN_SIDE = 3;
const REC_HEIGHT = 48;
const MIN_CONF = 0.5;

/** Slika RGBA ({ data, width, height }) → bilinearno vzorčenje ene točke (r, g, b). */
function sample(img, x, y, out) {
  const { data, width, height } = img;
  x = Math.min(Math.max(x, 0), width - 1);
  y = Math.min(Math.max(y, 0), height - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, width - 1), y1 = Math.min(y0 + 1, height - 1);
  const fx = x - x0, fy = y - y0;
  for (let c = 0; c < 3; c++) {
    const a = data[(y0 * width + x0) * 4 + c], b = data[(y0 * width + x1) * 4 + c];
    const d = data[(y1 * width + x0) * 4 + c], e = data[(y1 * width + x1) * 4 + c];
    out[c] = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
  }
}

/** Tenzor [1, 3, h, w] (BGR, 0–1) iz pravokotnika z izhodiščem o, smerema u (širina) in v (višina). */
function toTensor(img, o, u, v, w, h) {
  const plane = w * h;
  const t = new Float32Array(3 * plane);
  const px = [0, 0, 0];
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      sample(img, o[0] + u[0] * i + v[0] * j, o[1] + u[1] * i + v[1] * j, px);
      const k = j * w + i;
      t[k] = px[2] / 255;             // B
      t[plane + k] = px[1] / 255;     // G
      t[2 * plane + k] = px[0] / 255; // R
    }
  }
  return t;
}

const ceil32 = v => Math.max(32, Math.ceil(v / 32) * 32);

/** Velikost za iskanje: širina okoli DET_WIDTH, oboje deljivo z 32, ne več kot DET_MAX_PX točk. */
export function detSize(width, height) {
  let s = DET_WIDTH / width;
  if (width * s * height * s > DET_MAX_PX) s = Math.sqrt(DET_MAX_PX / (width * height));
  return { w: ceil32(width * s), h: ceil32(height * s) };
}

/**
 * Območja besedila iz verjetnostne mape (h × w): povezana območja nad pragom,
 * vsako kot zasukan pravokotnik (središče, glavna os iz momentov, razteg do robov).
 * Vrne [{ cx, cy, ux, uy, len, thick, score }] v koordinatah mape.
 */
export function findBoxes(prob, w, h) {
  const label = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  const boxes = [];
  for (let start = 0; start < w * h; start++) {
    if (label[start] !== -1 || prob[start] < DET_THRESH) continue;
    // Poplavljanje (4-sosedstvo), sproti seštevam momente.
    let sp = 0, n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sp_ = 0;
    const pts = [];
    stack[sp++] = start;
    label[start] = boxes.length;
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p - x) / w;
      pts.push(p);
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sp_ += prob[p];
      if (x > 0 && label[p - 1] === -1 && prob[p - 1] >= DET_THRESH) { label[p - 1] = boxes.length; stack[sp++] = p - 1; }
      if (x < w - 1 && label[p + 1] === -1 && prob[p + 1] >= DET_THRESH) { label[p + 1] = boxes.length; stack[sp++] = p + 1; }
      if (y > 0 && label[p - w] === -1 && prob[p - w] >= DET_THRESH) { label[p - w] = boxes.length; stack[sp++] = p - w; }
      if (y < h - 1 && label[p + w] === -1 && prob[p + w] >= DET_THRESH) { label[p + w] = boxes.length; stack[sp++] = p + w; }
    }
    const cx = sx / n, cy = sy / n;
    const cxx = sxx / n - cx * cx, cyy = syy / n - cy * cy, cxy = sxy / n - cx * cy;
    // Glavna os: vrstica je skoraj vodoravna, zato kot omejim na ±30° (sicer bi kratka beseda dobila poljuben kot).
    let ang = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    if (Math.abs(ang) > Math.PI / 6) ang = 0;
    const ux = Math.cos(ang), uy = Math.sin(ang);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const p of pts) {
      const x = p % w - cx, y = (p - (p % w)) / w - cy;
      const a = x * ux + y * uy, b = -x * uy + y * ux;
      if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b;
    }
    const len = a1 - a0 + 1, thick = b1 - b0 + 1;
    boxes.push(null); // rezervira oznako
    if (Math.min(len, thick) < MIN_SIDE || sp_ / n < BOX_THRESH) { boxes.pop(); boxes.push({ skip: true }); continue; }
    // Razširitev kot pri DB (d = površina · razmerje / obseg) na obe strani.
    const d = (len * thick * UNCLIP) / (2 * (len + thick));
    boxes[boxes.length - 1] = {
      cx: cx + ux * (a0 + a1) / 2 - uy * (b0 + b1) / 2,
      cy: cy + uy * (a0 + a1) / 2 + ux * (b0 + b1) / 2,
      ux, uy, len: len + 2 * d, thick: thick + 2 * d, score: sp_ / n,
    };
  }
  return boxes.filter(b => b && !b.skip);
}

/** CTC dekodiranje izhoda [1, T, C]: najverjetnejši znak v vsakem koraku, brez ponovitev in praznin. */
export function ctcDecode(data, T, C, dict) {
  let text = '', sum = 0, cnt = 0, prev = -1;
  for (let t = 0; t < T; t++) {
    let best = 0, bp = -Infinity;
    for (let c = 0; c < C; c++) { const v = data[t * C + c]; if (v > bp) { bp = v; best = c; } }
    if (best !== 0 && best !== prev) { text += dict[best - 1] ?? ''; sum += bp; cnt++; }
    prev = best;
  }
  return { text, conf: cnt ? sum / cnt : 0 };
}

/** Znaki iz kitajskega slovarja, ki jih model rad vrne namesto naših (polna širina, oklepaji). */
export function cleanText(s) {
  return s.normalize('NFKC')
    .replace(/[《〈]/g, '(').replace(/[》〉]/g, ')').replace(/[、]/g, ',').replace(/[。]/g, '.')
    .replace(/[⺀-鿿豈-﫿]/g, '') // kitajski znaki na računu ne morejo biti
    .replace(/\s+/g, ' ').trim();
}

/** Deli zložim v vrstice po sredini višine; v vrstici od leve proti desni, ločeno s presledki. */
export function toLines(parts) {
  if (!parts.length) return '';
  const avg = parts.reduce((s, p) => s + p.h, 0) / parts.length;
  const rows = [];
  for (const p of [...parts].sort((a, b) => a.y - b.y)) {
    const row = rows.find(r => Math.abs(r.y - p.y) < avg * 0.5);
    if (row) { row.parts.push(p); row.y = (row.y * (row.parts.length - 1) + p.y) / row.parts.length; } else rows.push({ y: p.y, parts: [p] });
  }
  return rows.sort((a, b) => a.y - b.y)
    .map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.text).join('   '))
    .join('\n');
}

/**
 * Prebere besedilo s slike. `ort`: onnxruntime (web ali node), `sessions`: { det, rec } (InferenceSession),
 * `dict`: seznam znakov, `img`: { data (RGBA), width, height }. `onProgress(delež)`.
 * Vrne besedilo po vrsticah.
 */
export async function recognize(ort, sessions, dict, img, onProgress = () => {}) {
  const { w, h } = detSize(img.width, img.height);
  const sx = img.width / w, sy = img.height / h;
  const input = toTensor(img, [0, 0], [sx, 0], [0, sy], w, h);
  const detOut = await sessions.det.run({ [sessions.det.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, h, w]) });
  const map = detOut[sessions.det.outputNames[0]];
  const boxes = findBoxes(map.data, map.dims[3], map.dims[2]);
  onProgress(0.15);

  const parts = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    // Pravokotnik v koordinatah izvirne slike (mapa je enake velikosti kot vhod za iskanje).
    const ux = b.ux * sx, uy = b.uy * sy, vx = -b.uy * sx, vy = b.ux * sy;
    const lenPx = b.len * Math.hypot(ux, uy), thickPx = b.thick * Math.hypot(vx, vy);
    const recW = Math.max(8, Math.min(1600, Math.round((REC_HEIGHT * lenPx) / thickPx)));
    const cx = b.cx * sx, cy = b.cy * sy;
    const nu = [ux / Math.hypot(ux, uy), uy / Math.hypot(ux, uy)], nv = [vx / Math.hypot(vx, vy), vy / Math.hypot(vx, vy)];
    const o = [cx - nu[0] * lenPx / 2 - nv[0] * thickPx / 2, cy - nu[1] * lenPx / 2 - nv[1] * thickPx / 2];
    const stepU = [nu[0] * lenPx / recW, nu[1] * lenPx / recW], stepV = [nv[0] * thickPx / REC_HEIGHT, nv[1] * thickPx / REC_HEIGHT];
    const t = toTensor(img, o, stepU, stepV, recW, REC_HEIGHT);
    const out = (await sessions.rec.run({ [sessions.rec.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, REC_HEIGHT, recW]) }))[sessions.rec.outputNames[0]];
    const { text, conf } = ctcDecode(out.data, out.dims[1], out.dims[2], dict);
    const clean = cleanText(text);
    if (clean && conf >= MIN_CONF) parts.push({ text: clean, x: o[0], y: cy, h: thickPx });
    onProgress(0.15 + 0.85 * (i + 1) / boxes.length);
  }
  return toLines(parts);
}
