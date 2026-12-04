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
