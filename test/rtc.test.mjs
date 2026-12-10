// Testi hladilnika v službi (js/rtc.js). Izmišljeni izdelki in računi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roundUp, suggestPrice, piecesOf, rtcLots, rtcStatus, rtcTotals, lineId } from '../js/rtc.js';
import { purchases } from '../js/pantry.js';
import { storeOf } from '../js/shoplist.js';

const BAR = { id: 'p1', name: 'Čokoladna rezina Lesko', size: '40 g', terms: ['lesko'], variant: [], not: [], links: {} };
const rc = (date, store, items) => ({ date, description: store, amount: -1, currency: 'EUR', source: 'receipt', items });
const TX = [
  rc('2026-11-02', 'Mercator d.d.', [{ name: 'LESKO REZINA 3X40G', amount: 3.0, qty: 2 }]),    // 6 kosov po 0,50
  rc('2026-11-10', 'HOFER trgovina', [{ name: 'Lesko rezina 40 g', amount: 2.4, qty: 4 }]),    // 4 kosi po 0,60
  rc('2026-11-12', 'Mercator d.d.', [{ name: 'LESKO BELA REZINA 40G', amount: 0.9 }]),           // druga različica
];
const P = purchases(TX);
const lots = (product = BAR, opts = {}) => rtcLots(product, P, { storeOf, ...opts });

test('roundUp in suggestPrice: navzgor na 0,10 €, brez napak plavajoče vejice', () => {
  assert.equal(roundUp(0.6), 0.6);
  assert.equal(roundUp(0.61), 0.7);
  assert.equal(suggestPrice(0.5, 20), 0.6);
  assert.equal(suggestPrice(0.55, 20), 0.7);
  assert.equal(suggestPrice(null, 20), null);
});

test('piecesOf: količina × kosov v pakiranju', () => {
  assert.equal(piecesOf('LESKO 3X40G', 2, '40 g'), 6);
  assert.equal(piecesOf('Lesko 40 g', 4, '40 g'), 4);
  assert.equal(piecesOf('Pijača 0,5 l', 3, ''), 3);
  assert.equal(piecesOf('LESKO', 1, '40 g'), 1);
});

test('rtcLots: nakupi z računov, druga različica in zavrnjeno ime ne štejeta', () => {
  const l = lots();
  assert.deepEqual(l.map(x => [x.pcs, x.cost]), [[6, 0.5], [4, 0.6]]);
  const rejected = { ...BAR, links: { 'mine:hofer|lesko rezina 40 g': false } };
  assert.equal(lots(rejected).length, 1);
  const off = { [lineId(P[0])]: 0 };
  assert.deepEqual(lots(BAR, { overrides: off }).map(x => x.pcs), [4]);
  const manual = [{ id: 'm1', pid: 'p1', kind: 'buy', date: '2026-11-20', qty: 5, price: 0.45 }];
  assert.equal(lots(BAR, { moves: manual }).at(-1).cost, 0.45);
});

test('rtcStatus: FIFO nabavna cena, prodaja iz štetja, zaslužek', () => {
  const moves = [
    { id: 'a', pid: 'p1', kind: 'in', date: '2026-11-03', qty: 8, price: 0.8 },  // 6 po 0,50 + 2 po 0,60
    { id: 'b', pid: 'p1', kind: 'count', date: '2026-11-17', qty: 2 },           // prodanih 6 v 14 dneh
  ];
  const s = rtcStatus(BAR, lots(), moves, { margin: 20, today: '2026-11-17' });
  assert.equal(s.home, 2);
  assert.equal(s.fridge, 2);
  assert.equal(s.sold, 6);
  assert.equal(s.revenue, 4.8);
  assert.equal(s.cogs, 3);          // prodani so najstarejši: 6 × 0,50
  assert.equal(s.profit, 1.8);
  assert.equal(s.rate, 3);          // 6 kosov / 14 dni → 3 na teden
  assert.equal(s.fridgeCost, 0.6);
  assert.equal(s.homeCost, 0.6);
  assert.equal(s.suggest, 0.8);     // 0,60 × 1,2 = 0,72 → 0,80
  assert.equal(s.loads[0].cost, 0.53);
  assert.equal(s.loss, false);
});

test('rtcStatus: vlaganje brez računa, več naštetih, sprememba cene, počasna prodaja', () => {
  const moves = [
    { id: 'a', pid: 'p1', kind: 'in', date: '2026-11-01', qty: 12, price: 0.7 },  // na računih je le 10 kosov
    { id: 'b', pid: 'p1', kind: 'count', date: '2026-11-29', qty: 10 },           // 2 prodana v 4 tednih
    { id: 'c', pid: 'p1', kind: 'price', date: '2026-11-29', price: 0.5 },
  ];
  const s = rtcStatus(BAR, lots(), moves, { margin: 20, today: '2026-11-29' });
  assert.equal(s.noCost, 2);
  assert.equal(s.home, 0);
  assert.equal(s.sold, 2);
  assert.equal(s.price, 0.5);
  assert.equal(s.loss, true);       // 0,50 < 0,55 (nabavna kosov v hladilniku)
  assert.equal(s.suggest, 0.8);     // doma ni nič: zadnja nabavna 0,60
  const more = rtcStatus(BAR, lots(), [moves[0], { id: 'd', pid: 'p1', kind: 'count', date: '2026-11-02', qty: 14 }], { margin: 20, today: '2026-11-02' });
  assert.equal(more.fridge, 14);
  assert.equal(more.sold, 0);
  const slow = rtcStatus(BAR, lots(), [{ id: 'a', pid: 'p1', kind: 'in', date: '2026-11-01', qty: 10, price: 0.9 }, { id: 'b', pid: 'p1', kind: 'count', date: '2026-11-29', qty: 8 }], { margin: 20, today: '2026-11-29' });
  assert.ok(slow.weeksLeft > 4);
  assert.equal(slow.promo, 0.6);    // nabavna ~0,54 + 5 % → 0,60 < 0,90
  assert.deepEqual(rtcTotals([s]), { sold: 2, revenue: 1.4, profit: 0.4, stock: 5.5 }); // 10 kosov × 0,55
});

test('applyImport: najde obstoječi izdelek (tudi »bel« = »white«), doda novega, ne podvoji vpisov', async () => {
  const { applyImport } = await import('../js/rtc.js');
  const cat = [{ id: 'x1', name: 'Lesko', size: '', terms: ['lesko'], variant: [], not: [], links: {} },
    { id: 'x2', name: 'Lesko bela', size: '40 g', terms: ['lesko'], variant: ['bel'], not: [], links: {} }];
  const data = { products: [
    { key: 'l', name: 'Lesko', size: '40 g', terms: ['lesko'], from: '2026-12-05', sell: 1.3, moves: [{ date: '2026-11-20', kind: 'buy', qty: 6, price: 1.234, note: 'Trgovina' }, { date: '2026-11-20', kind: 'in', qty: 6, price: 1.3 }, { date: '2026-12-04', kind: 'count', qty: 0 }] },
    { key: 'lw', name: 'Lesko White', terms: ['lesko'], variant: ['white'], moves: [{ date: '2026-11-21', kind: 'buy', qty: 3, price: 0.9 }] },
    { key: 'nov', name: 'Rezina Nova', size: '30 g', terms: ['rezina nova'], moves: [] },
  ] };
  const r = applyImport(cat, [], data, k => `new-${k}`);
  assert.deepEqual(r.summary.map(x => [x.name, x.created, x.added]), [['Lesko', false, 3], ['Lesko bela', false, 1], ['Rezina Nova', true, 0]]);
  const p1 = r.products.find(p => p.id === 'x1');
  assert.deepEqual([p1.rtc, p1.rtcFrom, p1.sell, p1.size], [true, '2026-12-05', 1.3, '40 g']);
  assert.equal(r.moves[0].price, 1.23);
  assert.equal(r.moves.filter(m => m.pid === 'x2').length, 1);
  const again = applyImport(r.products, r.moves, data, k => `new-${k}`);
  assert.equal(again.moves.length, r.moves.length);
  assert.throws(() => applyImport(cat, [], { products: [{ key: 'l', name: 'L', terms: ['l'], moves: [{ date: 'včeraj', kind: 'in', qty: 1, price: 1 }] }] }));
  assert.throws(() => applyImport(cat, [], { products: [{ key: 'l', name: 'L', terms: ['l'], moves: [{ date: '2026-11-20', kind: 'in', qty: 1 }] }] }));
});

test('uniformPrice: povprečna nabavna cena vse zaloge (doma + hladilnik), navzgor na 0,10 €', async () => {
  const { uniformPrice } = await import('../js/rtc.js');
  const a = { home: 28, homeValue: 16.8, fridgeEst: 3, fridgeValue: 3.69 };   // 0,60 doma, 1,23 v hladilniku
  const b = { home: 59, homeValue: 49.8, fridgeEst: 0, fridgeValue: 0 };
  assert.deepEqual(uniformPrice([a, b]), { price: 0.8, pcs: 90, value: 70.29 });
  assert.equal(uniformPrice([{ home: 0, homeValue: 0, fridgeEst: 0, fridgeValue: 0 }]), null);
});

test('rtcProfit: zaslužek po mesecih (na dan štetja), po izdelkih in še v zalogi', async () => {
  const { rtcProfit } = await import('../js/rtc.js');
  const moves = [
    { id: 'a', pid: 'p1', kind: 'in', date: '2026-11-03', qty: 8, price: 0.8 },
    { id: 'b', pid: 'p1', kind: 'count', date: '2026-11-17', qty: 5 },   // 3 × (0,80 − 0,50)
    { id: 'c', pid: 'p1', kind: 'count', date: '2026-12-02', qty: 1 },   // 3 × 0,30 + 1 × (0,80 − 0,60)
  ];
  const s = rtcStatus(BAR, lots(), moves, { today: '2026-12-02' });
  const r = rtcProfit([{ name: 'Lesko', s }], 0.7);
  assert.equal(r.total, 2);
  assert.equal(r.sold, 7);
  assert.deepEqual(r.months.map(m => [m.month, m.profit, m.sold]), [['2026-12', 1.1, 4], ['2026-11', 0.9, 3]]);
  assert.equal(r.ahead, round(3 * 0.7 - 3 * 0.6));   // 1 v hladilniku + 2 doma, vsi po 0,60
});
const round = v => Math.round(v * 100) / 100;

test('Račun z oznako 🧊: postavka šteje iz vsake trgovine, false je ne šteje', async () => {
  const { rtcMatch, rtcNewProduct } = await import('../js/rtc.js');
  const tx = [
    rc('2026-11-21', 'Trgovina Neznana', [{ name: 'LESKO REZINA 3X40G', amount: 1.8, rtc: 'p1' }, { name: 'KRUH', amount: 1.2 }]),
    rc('2026-11-22', 'HOFER trgovina', [{ name: 'Lesko rezina 40 g', amount: 0.6, rtc: false }]),
    rc('2026-11-23', 'Mercator d.d.', [{ name: 'LESKO REZINA 40G', amount: 0.7, rtc: 'p9' }]),
  ];
  const l = rtcLots(BAR, purchases(tx), { storeOf });
  assert.deepEqual(l.map(x => [x.pcs, x.cost, x.store]), [[3, 0.6, 'Trgovina Neznana']]);
  const list = [{ ...BAR, rtc: true }, { id: 'p2', name: 'Drugo', terms: ['lesko'], variant: ['bel'], rtc: true }];
  assert.equal(rtcMatch(list, 'LESKO REZINA 3X40G')?.id, 'p1');
  assert.equal(rtcMatch(list, 'LESKO BELA REZINA 40G')?.id, 'p2');
  assert.equal(rtcMatch(list, 'KRUH'), null);
  assert.equal(rtcMatch([BAR], 'LESKO 40G'), null); // brez oznake rtc ne velja
  const p = rtcNewProduct('KOKOS PLOSCICA 3X25G', 'kokos ploscica', 'n1');
  assert.equal(p.rtc, true);
  assert.deepEqual(p.terms, ['kokos ploscica']);
  assert.equal(p.size.toLowerCase(), '25g');
  assert.equal(piecesOf('KOKOS PLOSCICA 3X25G', 1, p.size), 3);
});

test('rtcMatch: okrajšava »COK.« ni različica, ročni ✗ v Izdelkih velja', async () => {
  const { rtcMatch } = await import('../js/rtc.js');
  const KB = { id: 'k', name: 'Kinder Bueno', size: '43 g', terms: ['kinder bueno'], variant: [], rtc: true, links: {} };
  const KW = { ...KB, id: 'w', variant: ['white'] };
  assert.equal(rtcMatch([KB, KW], 'COK.KINDER BUENO 3X43G')?.id, 'k');
  assert.equal(rtcMatch([KB, KW], 'COK.KINDER BUENO WHITE')?.id, 'w');
  const no = { ...KB, links: { 'mine:mercator|cok.kinder bueno 3x43g': false } };
  assert.equal(rtcMatch([no], 'COK.KINDER BUENO 3X43G', 'mercator'), null);
});

test('Paket z več kosi: cena se razdeli na kose, kosi brez računa niso zastonj', async () => {
  const { packCountOf } = await import('../js/rtc.js');
  assert.equal(packCountOf('KINDER PINGUI 8X30G'), 8);
  assert.equal(packCountOf('Kinder Pingui 30 g x 8'), 8);
  assert.equal(packCountOf('PINGUI 8/1'), 8);
  assert.equal(packCountOf('PINGUI 8 KOS'), 8);
  assert.equal(packCountOf('MLEKO 1,5 L'), null);
  assert.equal(piecesOf('KINDER PINGUI 8X30G', 1, ''), 8);
  assert.equal(piecesOf('KINDER PINGUI 240G', 1, '30 g'), 8);
  const PG = { id: 'pg', name: 'Pingui', size: '30 g', terms: ['pingui'], variant: [], not: [], links: {} };
  const buy = purchases([rc('2026-12-09', 'Mercator d.d.', [{ name: 'KINDER PINGUI 8X30G', amount: 4.0 }])]);
  const l = rtcLots(PG, buy, { storeOf });
  assert.deepEqual(l.map(x => [x.pcs, x.cost]), [[8, 0.5]]);
  // vložil 10 (2 več, kot je na računu), prodal vse po 0,80: nabavna 10 × 0,50, ne 8 × 0,50
  const s = rtcStatus(PG, l, [
    { id: 'a', pid: 'pg', kind: 'in', date: '2026-12-09', qty: 10, price: 0.8 },
    { id: 'b', pid: 'pg', kind: 'count', date: '2026-12-10', qty: 0 },
  ], { margin: 0, today: '2026-12-10' });
  assert.equal(s.noCost, 2);
  assert.equal(s.cogs, 5);
  assert.equal(s.profit, 3);
});

test('Claude v oblaku: ime z računa pripisano izdelku (p) in kosi v paketu (k)', async () => {
  const { productLinks, validateTypes } = await import('../js/shoptypes.js');
  const PG = { id: 'pg', name: 'Pingui', size: '30 g', terms: ['pingui'], variant: [], not: [], links: {} };
  const buy = purchases([
    rc('2026-12-09', 'Ipertosano', [{ name: 'PING. KIND. 4+4', amount: 4.0 }]),          // neznana trgovina, ime brez »pingui«
    rc('2026-12-09', 'Mercator d.d.', [{ name: 'KINDER PINGUI COKO 8X30G', amount: 4.8 }]), // druga različica po Claudu
  ]);
  const data = { types: {}, items: { 'ping kind': { t: null, p: 'pg', k: 8 }, 'kinder pingui coko': { t: null, p: null } } };
  assert.deepEqual(validateTypes(data, null, new Set(['pg'])), []);
  assert.equal(validateTypes({ types: {}, items: { x: { t: null, p: 'zz', k: 0 } } }, null, new Set(['pg'])).length, 2);
  const assigned = productLinks(data);
  const l = rtcLots(PG, buy, { storeOf, assigned });
  assert.deepEqual(l.map(x => [x.pcs, x.cost]), [[8, 0.5]]);
  assert.equal(rtcLots(PG, buy, { storeOf }).length, 1); // brez Clauda ujame le »pingui« iz Mercatorja
  // ročni ✗ v Izdelkih ima prednost pred Claudom
  const no = { ...PG, links: { 'mine:Ipertosano|ping. kind. 4+4': false } };
  assert.equal(rtcLots(no, buy, { storeOf, assigned }).length, 0);
});
