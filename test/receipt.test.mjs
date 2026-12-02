// Testi branja računov (js/receipt.js) in jedra bralnika (js/paddle.js).
// Računi so izmišljeni, postavitev pa je kot na pravih (Mercator: ime v svoji vrstici, številke pod njim;
// Spar: vse v eni vrstici s stolpcem za popust). Vključene so tipične napake branja (č → c, 0 namesto O).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReceipt, numbersIn, explainLine } from '../js/receipt.js';
import { findBoxes, ctcDecode, cleanText, toLines, detSize } from '../js/paddle.js';

const NAMES = [{ pattern: 'mercator', builtin: true }, { pattern: 'interspar', builtin: true }, { pattern: 'spar', builtin: true }];
const TODAY = '2026-12-01';
const rows = r => r.items.map(i => [i.name, i.amount, i.qty ?? null, i.kg ?? null, i.disc ?? null]);

const MERCATOR = `Avt.koda:A   XXXXXX RC:0OO ODOBRENO
Mercator
Mercatord0.,Izmisljena cesta 1,
1000 Ljubljana
ID za DDV: SI00000000   Valuta:EUR
Market Testni Kraj
Datum/cas   14.11.2026 10:15:00
Racun   10000-1-10000
Naziv artikla Cena/EM   Kol.EM   Vrednost
COK.LESNIK MLECNA 100G
1,49   4   5,96
KEKS_PISKOTI KAKAV 200 G
-25,00%   2,40   2   3,60
MLEKO TRAJNO 3,5% 1L
1,09   3   3,27
BANANE
0,750 kg x 1,40   1,05
Skupaj (EUR)   13,88
ZNESEK PO DAVCNIH SKUPINAH
Davcna stop.   Osnova   DDV   Skupaj
9,50 %   12,68   1,20   13,88
Skupaj DDV:   12,68   1,20   13,88
ZA PLACILO (EUR)   13,88
Placano
VISA   13,88`;

const SPAR = `INTERSPAR
Hvala za
INTERSPAR Testni center, Izmisljena c.2
2000 Maribor
Spar Slovenija d.0.0,Izmisljena c.3,1000 Ljubljana
Vas nakup dne 28.11.2026 ob 18:05 uri
Izdelek   Kolicina   Cena Popust   Znesek
SOK JABOLKO 1L 1   1,29   0,00   1,29 C
KRUH POLBELI 500G   2   1,80   0,40   3,20B
JOGURT NAVADNI 180G   3   0,45   0,00   1,35B
SKUPAJ   EUR   5,84
VISA   EUR   5,84
DDV%   NETO   DDV   BRUTO
B   4,15   0,40   4,55
c   1,06   0.23   1,29
Popust pri tem   0,40`;

test('Mercator: ime nad številkami, količina v stolpcu, popust v odstotkih, teža', () => {
  const r = parseReceipt(MERCATOR, { names: NAMES, today: TODAY });
  assert.equal(r.store, 'Mercator');
  assert.equal(r.date, '2026-11-14');
  assert.equal(r.total, 13.88);
  assert.equal(r.payment, 'card');
  assert.equal(r.matches, true);
  assert.deepEqual(rows(r), [
    ['COK.LESNIK MLECNA 100G', 5.96, 4, null, null], // »COK.« = čokolada
    ['KEKS PISKOTI KAKAV 200 G', 3.6, 2, null, 1.2],
    ['MLEKO TRAJNO 3,5% 1L', 3.27, 3, null, null],
    ['BANANE', 1.05, null, 0.75, null],
  ]);
});

test('Spar: vse v eni vrstici, stolpec za popust, davčna oznaka zraven ali ločeno', () => {
  const r = parseReceipt(SPAR, { names: NAMES, today: TODAY });
  assert.equal(r.store, 'Interspar');
  assert.equal(r.date, '2026-11-28');
  assert.equal(r.total, 5.84);
  assert.equal(r.matches, true);
  assert.deepEqual(rows(r), [
    ['SOK JABOLKO 1L', 1.29, null, null, null],
    ['KRUH POLBELI 500G', 3.2, 2, null, 0.4],
    ['JOGURT NAVADNI 180G', 1.35, 3, null, null],
  ]);
});

test('Spar ročno prepisan (en presledek med stolpci) da isti rezultat', () => {
  const r = parseReceipt(SPAR.replace(/ {2,}/g, ' '), { names: NAMES, today: TODAY });
  assert.equal(r.matches, true);
  assert.deepEqual(rows(r).map(x => x.slice(0, 3)), [['SOK JABOLKO 1L', 1.29, null], ['KRUH POLBELI 500G', 3.2, 2], ['JOGURT NAVADNI 180G', 1.35, 3]]);
});

test('explainLine: količina × cena − popust = znesek, sicer null', () => {
  assert.deepEqual(explainLine(numbersIn('2   1,59   0,60   2,58B'), 2.58), { qty: 2, unit: 1.59, disc: 0.6 });
  assert.deepEqual(explainLine(numbersIn('3,69   8   29,52'), 29.52), { qty: 8, unit: 3.69, disc: 0 });
  assert.deepEqual(explainLine(numbersIn('-20,76%   2,89   3   6,87'), 6.87), { qty: 3, unit: 2.89, disc: 1.8 });
  assert.deepEqual(explainLine(numbersIn('2,000 KOS x 1,09   2,18 C'), 2.18), { qty: 2, unit: 1.09, disc: 0 });
  assert.equal(explainLine(numbersIn('1   0,34   0,00   0,84 C'), 0.84), null); // napačno prebrana cena: ne ugibam
  assert.deepEqual(numbersIn('-20, 76 %  2,89'), [{ v: -20.76, dec: 2, pct: true }, { v: 2.89, dec: 2, pct: false }]);
});

// ---------- Jedro bralnika ----------

test('detSize: širina okoli 1600, deljivo z 32, omejeno število točk', () => {
  assert.deepEqual(detSize(1500, 2000), { w: 1600, h: 2144 });
  const big = detSize(1000, 10000); // zelo dolg račun
  assert.ok(big.w % 32 === 0 && big.h % 32 === 0 && big.w * big.h <= 1632 * 2592);
});

test('findBoxes: dve vrstici kot dva pravokotnika, šum odpade', () => {
  const w = 40, h = 20, prob = new Float32Array(w * h);
  const fill = (x0, x1, y0, y1, v = 0.9) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) prob[y * w + x] = v; };
  fill(2, 30, 2, 5);
  fill(5, 20, 12, 15);
  fill(35, 35, 18, 18); // ena točka: premajhno
  fill(36, 38, 1, 9, 0.35); // nad pragom, a premalo verjetno v povprečju
  const boxes = findBoxes(prob, w, h).sort((a, b) => a.cy - b.cy);
  assert.equal(boxes.length, 2);
  assert.ok(Math.abs(boxes[0].cx - 16) < 0.5 && Math.abs(boxes[0].cy - 3.5) < 0.5);
  assert.ok(boxes[0].len > 29 && boxes[0].thick > 4); // razširjeno
  assert.ok(Math.abs(boxes[0].uy) < 1e-9); // vodoravno
});

test('ctcDecode: brez praznin in ponovitev; cleanText popravi znake iz kitajskega slovarja', () => {
  const dict = ['a', 'b', ','];
  // koraki: a a _ a b , ,  → "aab,"
  const steps = [1, 1, 0, 1, 2, 3, 3];
  const C = 4, data = new Float32Array(steps.length * C);
  steps.forEach((c, t) => { data[t * C + c] = 1; });
  assert.equal(ctcDecode(data, steps.length, C, dict).text, 'aab,');
  assert.equal(cleanText('-20，76%  ZA PLACILO (EUR》 席58,53'), '-20,76% ZA PLACILO (EUR) 58,53');
});

test('toLines: deli na isti višini so ena vrstica, od leve proti desni', () => {
  const t = toLines([
    { text: '29,52', x: 300, y: 101, h: 20 }, { text: '3,69', x: 10, y: 100, h: 20 }, { text: '8', x: 150, y: 99, h: 20 },
    { text: 'KINDER', x: 10, y: 70, h: 20 },
  ]);
  assert.equal(t, 'KINDER\n3,69   8   29,52');
});

test('okrajšava »ČOK.« (Mercator) je sladkarija', async () => {
  const { classify } = await import('../js/products.js');
  assert.equal(classify('COK.KINDER BUENO 3X43G'), 'sladko');
  assert.equal(classify('ČOK.LEŠNIK 100G'), 'sladko');
});

test('Lidl: količina v svoji vrstici (»3 x 0,22«) pod ali nad imenom', () => {
  const names = [{ pattern: 'lidl', builtin: true }];
  const shape = t => parseReceipt(t, { names, today: TODAY }).items.map(i => [i.name, i.amount, i.qty ?? null, i.kg ?? null]);
  assert.deepEqual(shape('Lidl\nZEMLJA   0,66 B\n3 x 0,22\nMLEKO 1L   1,09 B\nSKUPAJ   1,75'), [['ZEMLJA', 0.66, 3, null], ['MLEKO 1L', 1.09, null, null]]);
  assert.deepEqual(shape('Lidl\n3x 0,22\nZEMLJA   0,66 B\nSKUPAJ   0,66'), [['ZEMLJA', 0.66, 3, null]]);
  assert.deepEqual(shape('Lidl\nJABOLKA   1,05 B\n0,750 kg x 1,40\nSKUPAJ   1,05'), [['JABOLKA', 1.05, null, 0.75]]);
  assert.deepEqual(shape('Lidl\nZEMLJA   0,66 B\n2 x 0,50\nSKUPAJ   0,66'), [['ZEMLJA', 0.66, null, null]]); // se ne izide: ne ugibam
});
