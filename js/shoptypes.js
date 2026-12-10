// Vrste izdelkov (npr. »piščančji file«): enak izdelek iz različnih trgovin na enem mestu, s ceno na kg, l ali kos.
// Razvrstitev (katero ime z računa je katera vrsta) pripravi večerno opravilo Claude v oblaku (scraper/razvrsti.mjs)
// in jo shrani v Supabase shop_types. Primerjavo cen izračuna aplikacija sama iz šifriranih nakupov.
// Brez brskalnika, da se da preizkusiti.
//
// Oblika razvrstitve: { types: { id: { name, g, basis: 'kg'|'l'|'kos', terms: [...], not?: [...] } },
//                       items: { itemKey: { t: id | null, q?: število, u?: 'kg'|'l'|'kos', p?: id izdelka | null, k?: kosov } }, note?, at? }
// q/u pri izdelku: velikost pakiranja, če je ni v imenu (npr. jajca: q 10, u kos).
// p/k: kateremu tvojemu izdelku iz knjižnice (Izdelki) pripada ime z računa (null = nobenemu) in koliko kosov za
// prodajo je v enem pakiranju (Kinder Pingui 8 x 30 g → 8). Uporablja ga hladilnik RTC.

import { packSize } from './products.js';
import { nameMatches } from './catalog.js';

const round2 = v => Math.round(v * 100) / 100;
const BASIS = new Set(['kg', 'l', 'kos']);
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Preveri razvrstitev; `keys` = ključi izdelkov z računov, `products` = id-ji izdelkov iz knjižnice. Vrne seznam napak (prazen = v redu). */
export function validateTypes(data, keys = null, products = null) {
  const err = [];
  if (!data || typeof data.types !== 'object' || typeof data.items !== 'object' || !data.types || !data.items) return ['manjka types ali items'];
  for (const [id, t] of Object.entries(data.types)) {
    if (!ID.test(id)) err.push(`vrsta »${id}«: id samo male črke, številke in -`);
    if (!t?.name) err.push(`vrsta ${id}: manjka name`);
    if (!BASIS.has(t?.basis)) err.push(`vrsta ${id}: basis mora biti kg, l ali kos`);
    if (!Array.isArray(t?.terms) || !t.terms.length) err.push(`vrsta ${id}: terms mora biti neprazen seznam`);
    if (t?.not != null && !Array.isArray(t.not)) err.push(`vrsta ${id}: not mora biti seznam`);
  }
  for (const [key, i] of Object.entries(data.items)) {
    if (keys && !keys.has(key)) err.push(`izdelek »${key}« ni med imeni z računov`);
    if (i?.t != null && !data.types[i.t]) err.push(`izdelek »${key}«: neznana vrsta ${i.t}`);
    if (i?.q != null && !(i.q > 0)) err.push(`izdelek »${key}«: q mora biti pozitivno število`);
    if (i?.u != null && !BASIS.has(i.u)) err.push(`izdelek »${key}«: u mora biti kg, l ali kos`);
    if (i?.p != null && (typeof i.p !== 'string' || (products && !products.has(i.p)))) err.push(`izdelek »${key}«: p mora biti id izdelka iz catalog ali null`);
    if (i?.k != null && !(Number.isInteger(i.k) && i.k >= 1 && i.k <= 100)) err.push(`izdelek »${key}«: k mora biti celo število 1–100`);
  }
  return err;
}

/**
 * Tedenska sprememba (delta) združena z dosedanjo razvrstitvijo: nove in spremenjene vrste ter izdelki se
 * prepišejo, opravilo samo ne more ničesar izbrisati. Odpadejo le izdelki, ki jih aplikacija ni več poslala
 * (`keys`: npr. račun iz restavracije), in vrste, ki potem nimajo nobenega izdelka.
 * delta: { types?, items?, note? }
 */
export function mergeTypes(prev, delta, keys = null) {
  const old = Object.entries(prev?.items ?? {}).filter(([k]) => !keys || keys.has(k));
  const items = { ...Object.fromEntries(old), ...(delta?.items ?? {}) };
  const used = new Set(Object.values(items).map(i => i?.t).filter(Boolean));
  const types = { ...(prev?.types ?? {}), ...(delta?.types ?? {}) };
  return {
    types: keys ? Object.fromEntries(Object.entries(types).filter(([id]) => used.has(id))) : types,
    items,
    note: delta?.note ?? prev?.note ?? '',
  };
}

/** Število kosov v imenu: »10 kos«, »10/1«, »x10«. */
const piecesIn = name => {
  const m = String(name).toLowerCase().match(/(\d{1,3})\s?(?:kos|kom)\b|\b(\d{1,3})\s?\/\s?1\b|\bx\s?(\d{1,3})\b/);
  const n = m && Number(m[1] ?? m[2] ?? m[3]);
  return n > 0 ? n : null;
};

/**
 * Koliko enot (kg, l ali kosov) je v nakupu. Vrne null, če se ne da ugotoviti (takega nakupa ne primerjamo).
 * p: nakup iz pantry.purchases ({ name, amount, qty, kg }), info: razvrstitev izdelka ({ q, u }).
 */
export function unitsOf(p, basis, info = {}) {
  if (basis === 'kg' && p.kg) return p.kg;
  if (basis === 'kos') return p.qty * (info.u === 'kos' && info.q ? info.q : piecesIn(p.name) ?? 1);
  if (info.u === basis && info.q) return p.qty * info.q;
  const s = packSize(p.name);
  return s && s.unit === basis ? p.qty * s.qty : null;
}

/** Cena akcije na enoto vrste ali null. */
function dealUnitPrice(d, basis) {
  if (basis === 'kos') return round2(d.p / (piecesIn(d.n) ?? 1));
  if (d.uu === basis && d.up > 0) return d.up;
  const s = packSize(d.n);
  return s && s.unit === basis ? round2(d.p / s.qty) : null;
}

/**
 * Primerjava po vrstah. purchases: pantry.purchases(...), data: razvrstitev, deals: današnje akcije,
 * storeOf: ime trgovine z računa → koda (mercator, spar …) ali null.
 * Vrne [{ id, type, spent, count, stores: [{ store, count, units, avg, last, lastDate, min }], best, deals: [{ deal, price }] }]
 * – trgovine po povprečni ceni na enoto (najcenejša prva), vrste po porabi.
 */
export function compareTypes(purchases, data, deals = [], { storeOf = () => null, from = '', to = '9999' } = {}) {
  if (!data?.types) return [];
  const out = new Map();
  for (const p of purchases) {
    if (p.date < from || p.date > to) continue;
    const info = data.items?.[p.key];
    const type = info?.t && data.types[info.t];
    if (!type) continue;
    const e = out.get(info.t) ?? { id: info.t, type, spent: 0, count: 0, stores: new Map() };
    e.spent += p.amount;
    e.count++;
    const units = unitsOf(p, type.basis, info);
    if (units > 0) {
      const code = storeOf(p.store) ?? (p.store || '?');
      const s = e.stores.get(code) ?? { store: code, count: 0, units: 0, paid: 0, min: Infinity, last: null, lastDate: '' };
      const price = (p.amount + (p.disc ?? 0)) / units; // redna cena (popust na računu ne šteje)
      s.count++;
      s.units += units;
      s.paid += p.amount;
      s.min = Math.min(s.min, p.amount / units);
      if (p.date >= s.lastDate) { s.last = price; s.lastDate = p.date; }
      e.stores.set(code, s);
    }
    out.set(info.t, e);
  }
  return [...out.values()].map(e => {
    const stores = [...e.stores.values()]
      .map(s => ({ store: s.store, count: s.count, units: round2(s.units), avg: round2(s.paid / s.units), last: round2(s.last), lastDate: s.lastDate, min: round2(s.min) }))
      .sort((a, b) => a.avg - b.avg);
    const dl = deals
      .filter(d => nameMatches(e.type, d.n))
      .map(d => ({ deal: d, price: dealUnitPrice(d, e.type.basis) }))
      .filter(x => x.price > 0)
      .sort((a, b) => a.price - b.price);
    return { id: e.id, type: e.type, spent: round2(e.spent), count: e.count, stores, best: stores[0] ?? null, deals: dl };
  }).sort((a, b) => b.spent - a.spent);
}

/** Ključi izdelkov z računov, ki še niso v Supabase (za pošiljanje imen). known: Set ključev. */
export function newItemNames(purchases, known) {
  const m = new Map();
  for (const p of purchases) if (!known.has(p.key)) m.set(p.key, { key: p.key, name: p.name, g: p.g ?? null });
  return [...m.values()];
}

/** Povezave z izdelki iz razvrstitve: { [itemKey]: { p, k } } (samo izdelki s p ali k). */
export function productLinks(data) {
  const out = {};
  for (const [key, i] of Object.entries(data?.items ?? {})) {
    if (i && ('p' in i || i.k != null)) out[key] = { p: i.p ?? null, ...(i.k != null ? { k: i.k } : {}) };
  }
  return out;
}

/** Izdelki iz knjižnice, kot gredo opravilu: brez cen, samo za prepoznavanje. */
export function catalogForCloud(products) {
  return (products ?? []).map(p => ({ id: p.id, name: p.name, size: p.size || '', terms: p.terms ?? [], variant: p.variant ?? [], rtc: !!p.rtc }));
}
