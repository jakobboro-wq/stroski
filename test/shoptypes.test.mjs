// Testi vrst izdelkov (js/shoptypes.js). Izmišljeni podatki.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTypes, unitsOf, compareTypes, newItemNames } from '../js/shoptypes.js';
import { purchases } from '../js/pantry.js';
import { storeOf } from '../js/shoplist.js';

const DATA = {
  types: {
    'piscancji-file': { name: 'Piščančji file', g: 'meso', basis: 'kg', terms: ['piscancji file', 'pisc file'], not: ['hrenovk'] },
    jajca: { name: 'Jajca', g: 'mlecni', basis: 'kos', terms: ['jajca'] },
  },
  items: {
    'pisc file': { t: 'piscancji-file' },
    'piscancji file': { t: 'piscancji-file' },
    'jajca': { t: 'jajca', q: 10, u: 'kos' },
    'vrecka': { t: null },
  },
};
const rc = (date, store, items) => ({ date, description: store, amount: -1, currency: 'EUR', source: 'receipt', items });
const TX = [
  rc('2026-11-02', 'Mercator d.d.', [{ name: 'PISC.FILE 500G', amount: 5.0, g: 'meso' }, { name: 'JAJCA M 10/1', amount: 3.2, g: 'mlecni' }]),
  rc('2026-11-09', 'Mercator d.d.', [{ name: 'PISC.FILE 500G', amount: 4.5, disc: 0.5, g: 'meso' }]),
  rc('2026-11-16', 'HOFER trgovina', [{ name: 'Piščančji file 1 kg', amount: 8.99, g: 'meso' }, { name: 'VRECKA', amount: 0.05, g: 'drugo' }]),
];

test('validateTypes: pravilna oblika brez napak, napake poimenovane', () => {
  assert.deepEqual(validateTypes(DATA, new Set(Object.keys(DATA.items))), []);
  const bad = validateTypes({ types: { 'Pišč': { name: 'x', basis: 'g', terms: [] } }, items: { tuj: { t: 'nic' } } }, new Set());
  assert.equal(bad.length, 5);
  assert.deepEqual(validateTypes(null), ['manjka types ali items']);
});

test('unitsOf: teža, velikost v imenu, kosi iz razvrstitve', () => {
  assert.equal(unitsOf({ name: 'BANANE', qty: 1, kg: 0.75 }, 'kg'), 0.75);
  assert.equal(unitsOf({ name: 'PISC.FILE 500G', qty: 2 }, 'kg'), 1);
  assert.equal(unitsOf({ name: 'JAJCA M', qty: 1 }, 'kos', { q: 10, u: 'kos' }), 10);
  assert.equal(unitsOf({ name: 'JAJCA M 10/1', qty: 2 }, 'kos'), 20);
  assert.equal(unitsOf({ name: 'SIR GAUDA', qty: 1 }, 'kg'), null);
});

test('compareTypes: ista vrsta iz več trgovin, najcenejša prva, akcije po ceni na enoto', () => {
  const deals = [
    { s: 'lidl', n: 'Piščančji file, 600 g', p: 4.79 },
    { s: 'tus', n: 'Piščančje hrenovke, file 200 g', p: 1.99 },
    { s: 'spar', n: 'Jajca L, 10 kos', p: 2.99 },
  ];
  const r = compareTypes(purchases(TX), DATA, deals, { storeOf });
  assert.deepEqual(r.map(x => x.id), ['piscancji-file', 'jajca']);
  const f = r[0];
  assert.equal(f.count, 3);
  assert.deepEqual(f.stores.map(s => [s.store, s.avg, s.last, s.count]), [['hofer', 8.99, 8.99, 1], ['mercator', 9.5, 10, 2]]);
  assert.deepEqual(f.deals.map(d => [d.deal.s, d.price]), [['lidl', 7.98]]); // hrenovke izločene
  assert.deepEqual(r[1].stores.map(s => [s.store, s.avg]), [['mercator', 0.32]]);
  assert.deepEqual(r[1].deals.map(d => d.price), [0.3]);
  assert.deepEqual(compareTypes(purchases(TX), null), []);
});

test('newItemNames: samo novi ključi, eno ime na ključ', () => {
  const n = newItemNames(purchases(TX), new Set(['pisc file']));
  assert.deepEqual(n.map(x => x.key).sort(), ['jajca', 'piscancji file', 'vrecka']);
  assert.ok(n.every(x => x.name && !('amount' in x) && !('date' in x)));
});

test('mergeTypes: sprememba se doda, nič se ne izbriše', async () => {
  const { mergeTypes } = await import('../js/shoptypes.js');
  const m = mergeTypes(DATA, { types: { mleko: { name: 'Mleko', g: 'mlecni', basis: 'l', terms: ['mleko'] } }, items: { 'mleko trajno': { t: 'mleko' }, vrecka: { t: null } }, note: 'nov teden' });
  assert.deepEqual(Object.keys(m.types).sort(), ['jajca', 'mleko', 'piscancji-file']);
  assert.equal(Object.keys(m.items).length, 5);
  assert.equal(m.note, 'nov teden');
  assert.deepEqual(mergeTypes(null, { types: {}, items: {} }), { types: {}, items: {}, note: '' });
});

test('purchases: samo računi iz trgovin z živili (restavracija ne šteje)', async () => {
  const { isGroceryReceipt } = await import('../js/pantry.js');
  const part = (description, categoryId, receiptId, items) => ({ date: '2026-11-20', description, categoryId, receiptId, amount: -5, currency: 'EUR', source: 'receipt', items });
  const tx = [
    part('McDonald\'s Maribor', 'dining', 'r1', [{ name: 'NUGGETS', amount: 4 }]),
    part('McDonalds', 'groceries', 'r2', [{ name: 'COCA COLA ZERO', amount: 2 }]), // ročno napačna kategorija
    part('INTERSPAR', 'groceries', 'r3', [{ name: 'JOGURT GRSKI', amount: 1 }]),
    part('INTERSPAR', 'household', 'r3', [{ name: 'CISTILO', amount: 3 }]), // drugi del istega računa
    part('Kmetija Novak', 'groceries', 'r4', [{ name: 'JAJCA', amount: 3 }]),
    part('Lekarna', 'health', 'r5', [{ name: 'ASPIRIN', amount: 6 }]),
  ];
  assert.deepEqual(purchases(tx).map(p => p.name).sort(), ['CISTILO', 'JAJCA', 'JOGURT GRSKI']);
  assert.equal(isGroceryReceipt([{ description: 'Mercator', categoryId: 'dining' }]), true);
});

test('mergeTypes s ključi: odpadejo izdelki, ki jih ni več, in vrste brez izdelkov', async () => {
  const { mergeTypes } = await import('../js/shoptypes.js');
  const m = mergeTypes(DATA, { items: { mleko: { t: null } } }, new Set(['pisc file', 'mleko']));
  assert.deepEqual(Object.keys(m.items).sort(), ['mleko', 'pisc file']);
  assert.deepEqual(Object.keys(m.types), ['piscancji-file']);
});
