// Hladilnik v službi (RTC): izdelki, ki jih nakupiš in prodajaš sodelavcem (tablica s karticami).
// Nakupi pridejo z računov (izdelki iz knjižnice z oznako rtc), vlaganja, cene na tablici in štetja vpišeš sam.
// Iz tega: zaloga doma in v hladilniku, nabavna cena po vrstnem redu nakupa (FIFO), predlog prodajne
// cene (nabavna + marža), hitrost prodaje in zaslužek. Brez brskalnika, da se da preizkusiti.
//
// Premiki (nastavitev »rtc«): { id, date, pid, kind: 'in' | 'count' | 'price' | 'buy', qty?, price? }
//   in    – vložil qty kosov v hladilnik, na tablici nastavil ceno price (€/kos)
//   count – preštel: v hladilniku je qty kosov
//   price – spremenil ceno na tablici za vse kose v hladilniku
//   buy   – nakup brez slikanega računa: qty kosov po price (€/kos)

import { norm, packSize } from './products.js';
import { productOffers, offerKey, variantKey, variantOf, nameMatches, sizeFits, newProduct } from './catalog.js';

const round2 = v => Math.round(v * 100) / 100;
const DAY = 86400000;
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** Zaokroži navzgor na korak (0,10 €), brez napake plavajoče vejice. */
export const roundUp = (v, step = 0.1) => round2(Math.ceil(round2(v / step) - 1e-9) * step);

/** Predlagana prodajna cena: nabavna + marža (%), zaokroženo navzgor na 0,10 €. */
export const suggestPrice = (cost, margin, step = 0.1) => (cost > 0 ? roundUp(cost * (1 + (margin ?? 0) / 100), step) : null);

/** Število kosov v pakiranju iz imena: »8X30G«, »8 x 30 g«, »30 g x 8«, »8/1«, »8 KOS« (2–48) ali null. */
export function packCountOf(name) {
  const t = norm(name ?? '');
  const m = t.match(/(?:^|[^\d.,])(\d{1,2})\s?[x*×]\s?\d/) ?? t.match(/\d\s?(?:kg|dag|g|ml|cl|dl|l)\s?[x*×]\s?(\d{1,2})\b/)
    ?? t.match(/(?:^|\s)(\d{1,2})\s?\/\s?1\b/) ?? t.match(/(?:^|\s)(\d{1,2})\s?(?:kos|kom)\b/);
  const k = m ? Number(m[1]) : 0;
  return k >= 2 && k <= 48 ? k : null;
}

/** Kosov v postavki računa: količina × kosov v pakiranju (»3 x 43 g« pri kosu 43 g → 3, »8X30G« → 8). */
export function piecesOf(name, qty, size) {
  const n = qty > 0 ? qty : 1;
  const one = packSize(size);
  const all = packSize(name);
  if (one && all && one.unit === all.unit) return n * Math.max(1, Math.round(all.qty / one.qty));
  return n * (packCountOf(name) ?? 1);
}

/** Oznaka postavke z računa (za ročni popravek števila kosov ali izločitev). */
export const lineId = p => `${p.date}|${norm(p.name)}|${p.amount}`;

/**
 * Nakupi izdelka kot serije (loti): z računov (ista pravila kot v Izdelkih: zavrnjena ali druga različica
 * ne štejejo) in ročni nakupi. overrides: { [lineId]: kosov } (0 = ne šteje za hladilnik).
 * assigned: odločitve Claude v oblaku { [itemKey]: { p: id izdelka | null, k?: kosov v pakiranju } }.
 * Prednost: 🧊 na računu > ročni popravek kosov > ročni ✓/✗ v Izdelkih > Claude v oblaku > pravila imena.
 * Vrne [{ id, date, store, name, pcs, cost (€/kos, plačano s popusti), src: 'receipt' | 'buy' }] po datumu.
 */
export function rtcLots(product, purchases, { storeOf = () => null, overrides = {}, moves = [], from = '', assigned = {} } = {}) {
  const ok = new Set(productOffers(product, { purchases, storeOf, assigned }, '9999-12-31')
    .filter(o => o.source === 'mine').map(o => o.key));
  const lots = [];
  for (const p of purchases) {
    if (p.date < from || p.rtc === false) continue; // false: na računu označeno, da ni za hladilnik
    // Na računu označeno za ta izdelek: šteje iz vsake trgovine. Označeno za drug izdelek: ne šteje.
    const marked = p.rtc === product.id;
    if (p.rtc && !marked) continue;
    const store = storeOf(p.store);
    const a = assigned[p.key];
    // Trgovina, ki je aplikacija ne pozna (npr. Ipertosano): šteje, če jo je Claude v oblaku pripisal temu izdelku.
    const byAgent = !store && a?.p === product.id && product.links?.[`mine:${offerKey(p.store, p.name)}`] !== false;
    if (!marked && !byAgent && (!store || !ok.has(`mine:${offerKey(store, p.name)}`))) continue;
    const id = lineId(p);
    const own = a?.p === product.id && a.k > 0 ? (p.qty > 0 ? p.qty : 1) * a.k : null;
    const pcs = overrides[id] ?? own ?? piecesOf(p.name, p.qty, product.size);
    if (!(pcs > 0)) continue;
    lots.push({ id, date: p.date, store: store ?? p.store ?? null, name: p.name, pcs, cost: round2(p.amount / pcs), paid: p.amount, src: 'receipt' });
  }
  for (const m of moves) {
    if (m.pid === product.id && m.kind === 'buy' && m.qty > 0) lots.push({ id: m.id, date: m.date, store: null, name: m.note ?? 'ročni vnos', pcs: m.qty, cost: m.price ?? null, paid: m.price != null ? round2(m.price * m.qty) : null, src: 'buy' });
  }
  return lots.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Izdelek hladilnika RTC, ki mu ustreza ime postavke z računa (ista pravila kot v Izdelkih: ročni ✓/✗,
 * sicer ista različica in velikost), ali null. store = trgovina (storeOf), če je znana.
 */
export function rtcMatch(products, name, store = null) {
  const size = name && packSize(name);
  const key = store ? `mine:${offerKey(store, name)}` : null;
  return products.find(p => {
    if (!p.rtc || !name || !nameMatches(p, name)) return false;
    const link = key ? p.links?.[key] : undefined;
    if (link != null) return link;
    return (p.variant === undefined || variantOf(p.terms, name).join(' ') === variantKey(p.variant))
      && (!size || sizeFits(packSize(p.size), size.qty, size.unit));
  }) ?? null;
}

/** Nov izdelek za hladilnik iz postavke z računa: ime brez količine, iskalno ime = ključ postavke, velikost iz imena. */
export function rtcNewProduct(name, key, id) {
  const clean = name.replace(/\b\d+\s*[x*]\s*(?=\d)/gi, '').replace(/\s+/g, ' ').trim();
  const p = newProduct(clean === clean.toUpperCase() ? clean.toLowerCase() : clean, id); // »KEKS MILKA« → »Keks milka«
  return { ...p, terms: [key], rtc: true };
}

/** Vzame n kosov iz vrste [{ pcs, cost, ... }] (FIFO). Vrne vzete dele; manjkajoči kosi imajo cost null. */
function take(queue, n) {
  const out = [];
  while (n > 0 && queue.length) {
    const h = queue[0];
    const k = Math.min(h.pcs, n);
    out.push({ ...h, pcs: k });
    h.pcs -= k;
    n -= k;
    if (h.pcs <= 0) queue.shift();
  }
  if (n > 0) out.push({ pcs: n, cost: null, missing: true });
  return out;
}
const sumPcs = list => list.reduce((s, x) => s + x.pcs, 0);
/** Povprečna cena znanih kosov ali null. */
const avgCost = list => {
  const known = list.filter(x => x.cost != null);
  const n = sumPcs(known);
  return n ? round2(known.reduce((s, x) => s + x.pcs * x.cost, 0) / n) : null;
};

const SLOW_DAYS = 28; // zaloga v hladilniku za več kot 4 tedne prodaje: predlagaj akcijo

/**
 * Stanje izdelka. lots: rtcLots, moves: vsi premiki (filtrira po pid), margin v %.
 * Vrne { home, fridge, fridgeEst, counted, sold, rate (kosov/teden), revenue, cogs, profit,
 *        homeCost, fridgeCost, lastCost, avgCost, price, suggest, promo, loss, noCost, loads, counts, lots }.
 */
export function rtcStatus(product, lots, moves, { margin = 20, today }) {
  const mine = moves.filter(m => m.pid === product.id && m.kind !== 'buy')
    .map((m, i) => ({ ...m, i })).sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i);
  const home = lots.map(l => ({ pcs: l.pcs, cost: l.cost, date: l.date }));
  const fridge = []; // [{ pcs, cost, price }]
  let price = null, sold = 0, revenue = 0, cogs = 0, firstIn = null, lastCount = null, noCost = 0;
  const loads = [], counts = [];
  // Kosi brez računa niso zastonj: za zaslužek štejejo po povprečni nabavni ceni nakupov (ocena).
  const estCost = avgCost(lots.map(l => ({ pcs: l.pcs, cost: l.cost })));
  // Vlaganje vzame najstarejše kose doma (FIFO), ne glede na datum: račun je lahko slikan šele pozneje.
  // Če kosov sploh ni (račun ni slikan), so brez nabavne cene (noCost).
  for (const m of mine) {
    if (m.kind === 'in' && m.qty > 0) {
      firstIn ??= m.date;
      if (m.price > 0) price = m.price;
      const got = take(home, m.qty);
      const missing = got.filter(x => x.missing).reduce((s, x) => s + x.pcs, 0);
      noCost += missing;
      for (const g of got) fridge.push({ pcs: g.pcs, cost: g.missing ? estCost : g.cost, price });
      loads.push({ ...m, cost: avgCost(got), missing });
    } else if (m.kind === 'price' && m.price > 0) {
      price = m.price;
      for (const f of fridge) f.price = price;
    } else if (m.kind === 'count' && m.qty >= 0) {
      const before = sumPcs(fridge);
      const s = before - m.qty;
      let rev = 0, cg = 0;
      if (s >= 0) {
        for (const x of take(fridge, s)) {
          if (x.missing) continue;
          sold += x.pcs;
          rev += x.pcs * (x.price ?? 0);
          if (x.cost != null) cg += x.pcs * x.cost;
        }
      } else fridge.push({ pcs: -s, cost: estCost, price }); // naštel več, kot je bilo vpisano
      revenue += rev;
      cogs += cg;
      counts.push({ ...m, sold: Math.max(0, s), before, revenue: round2(rev), profit: round2(rev - cg) });
      lastCount = m;
    }
  }
  const fridgeNow = sumPcs(fridge);
  const span = lastCount && firstIn ? Math.max(1, days(firstIn, lastCount.date)) : 0;
  const rate = span && sold ? sold / span : null; // kosov na dan
  const since = lastCount ? Math.max(0, days(lastCount.date, today)) : 0;
  const fridgeEst = lastCount && rate ? Math.max(0, Math.round(fridgeNow - rate * since)) : fridgeNow;
  const homeCost = avgCost(home);
  const fridgeCost = avgCost(fridge);
  const lastCost = [...lots].reverse().find(l => l.cost != null)?.cost ?? null;
  const base = homeCost ?? lastCost;
  const suggest = suggestPrice(base, margin);
  const slow = rate && fridgeEst > 0 && fridgeEst / rate > SLOW_DAYS;
  const promoPrice = suggestPrice(fridgeCost ?? base, Math.min(margin, 5));
  return {
    home: sumPcs(home), homeValue: round2(home.reduce((v, x) => v + x.pcs * (x.cost ?? lastCost ?? 0), 0)), fridge: fridgeNow,
    fridgeValue: round2(fridgeEst * (fridgeCost ?? lastCost ?? 0)), fridgeEst, counted: lastCount, sold,
    rate: rate ? round2(rate * 7) : null,
    weeksLeft: rate && fridgeEst ? round2(fridgeEst / rate / 7) : null,
    revenue: round2(revenue), cogs: round2(cogs), profit: round2(revenue - cogs),
    homeCost, fridgeCost, lastCost,
    avgCost: avgCost(lots.map(l => ({ pcs: l.pcs, cost: l.cost }))),
    bought: sumPcs(lots),
    price, suggest,
    promo: slow && price != null && promoPrice != null && promoPrice < price ? promoPrice : null,
    loss: price != null && fridgeCost != null && price < fridgeCost,
    noCost, loads, counts, lots,
  };
}

/**
 * Enotna cena za vse izdelke v hladilniku: povprečna nabavna cena zaloge, ki jo še imaš (doma in v hladilniku,
 * vsi izdelki skupaj), zaokrožena navzgor na 0,10 €. Ko kupiš ceneje ali dražje, se premakne sama.
 * Vrne { price, pcs, value } ali null, če zaloge ni.
 */
export function uniformPrice(list, step = 0.1) {
  const pcs = list.reduce((n, s) => n + s.home + s.fridgeEst, 0);
  const value = round2(list.reduce((v, s) => v + s.homeValue + s.fridgeValue, 0));
  return pcs > 0 && value > 0 ? { price: roundUp(value / pcs, step), pcs, value } : null;
}

/**
 * Seštevalnik zaslužka: prodaja se pokaže ob štetju, zato zaslužek šteje na dan štetja.
 * list: [{ name, s: rtcStatus }], price: cena za preostalo zalogo (enotna cena) ali null.
 * Vrne { total, revenue, sold, months: [{ month: '2026-11', profit, revenue, sold }] (najnovejši prvi),
 *        products: [{ name, profit, sold }], ahead (zaslužek, če prodaš vso zalogo po ceni price) }.
 */
export function rtcProfit(list, price = null) {
  const months = new Map();
  let total = 0, revenue = 0, sold = 0, ahead = 0;
  const products = [];
  for (const { name, s } of list) {
    for (const c of s.counts) {
      const k = c.date.slice(0, 7);
      const m = months.get(k) ?? { month: k, profit: 0, revenue: 0, sold: 0 };
      m.profit += c.profit;
      m.revenue += c.revenue;
      m.sold += c.sold;
      months.set(k, m);
    }
    total += s.profit;
    revenue += s.revenue;
    sold += s.sold;
    products.push({ name, profit: s.profit, sold: s.sold });
    const p = price ?? s.price;
    if (p != null) ahead += (s.home + s.fridgeEst) * p - s.homeValue - s.fridgeValue;
  }
  return {
    total: round2(total), revenue: round2(revenue), sold,
    months: [...months.values()].map(m => ({ ...m, profit: round2(m.profit), revenue: round2(m.revenue) })).sort((a, b) => b.month.localeCompare(a.month)),
    products: products.sort((a, b) => b.profit - a.profit),
    ahead: round2(ahead),
  };
}

/** Skupaj za vse izdelke: zaslužek, prodani kosi, vrednost zaloge po nabavni ceni. */
export function rtcTotals(list) {
  const t = { sold: 0, revenue: 0, profit: 0, stock: 0 };
  for (const s of list) {
    t.sold += s.sold;
    t.revenue += s.revenue;
    t.profit += s.profit;
    t.stock += s.homeValue + s.fridgeValue;
  }
  return { sold: t.sold, revenue: round2(t.revenue), profit: round2(t.profit), stock: round2(t.stock) };
}

// ---------- Uvoz vpisov (koda ali povezava #/rtc?uvoz=…, npr. pripravljena v pogovoru s Claude) ----------
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = new Set(['in', 'count', 'price', 'buy']);
const str = (v, max) => typeof v === 'string' && v.trim() && v.length <= max;
const list = (v, max) => Array.isArray(v) && v.length <= max && v.every(x => str(x, 40));

/**
 * Uvoz: { products: [{ key, name, size?, terms, variant?, not?, from?, sell?, moves: [{ date, kind, qty?, price?, note? }] }] }.
 * Izdelek poišče v knjižnici (ista različica in vsaj eno skupno iskalno ime), sicer ga doda. Izdelek dobi oznako rtc;
 * from = nakupi z računov pred tem dnem ne štejejo (vneseni so ročno). Vpisi imajo stalne id-je, ponoven uvoz jih ne podvoji.
 * Vrne { products, moves, summary: [{ name, created, added }] }; ob napačnih podatkih vrže napako.
 */
export function applyImport(catalog, moves, data, newPid = key => `p${Date.now().toString(36)}${key}`) {
  if (!data || !Array.isArray(data.products) || !data.products.length || data.products.length > 20) throw new Error('Uvoz nima izdelkov.');
  let products = [...catalog];
  const out = [...moves];
  const ids = new Set(moves.map(m => m.id));
  const summary = [];
  for (const d of data.products) {
    if (!/^[a-z0-9-]{1,20}$/.test(d.key ?? '') || !str(d.name, 80) || !list(d.terms, 10) || !d.terms.length
      || (d.variant != null && !list(d.variant, 10)) || (d.not != null && !list(d.not, 20)) || (d.size != null && !str(d.size, 20))
      || (d.from != null && !ISO.test(d.from)) || (d.sell != null && !(d.sell > 0 && d.sell < 1000))
      || !Array.isArray(d.moves) || d.moves.length > 300) throw new Error(`Napačen izdelek v uvozu: ${String(d.name ?? d.key).slice(0, 40)}`);
    const variant = variantKey(d.variant ?? []);
    let p = products.find(x => variantKey(x.variant ?? []) === variant && (x.terms ?? []).some(t => d.terms.includes(t)));
    const created = !p;
    if (!p) {
      p = { id: newPid(d.key), name: d.name.trim(), size: d.size ?? '', terms: d.terms, variant: d.variant ?? [], not: d.not ?? [], links: {} };
      products.push(p);
    }
    const next = { ...p, rtc: true, ...(d.from ? { rtcFrom: d.from } : {}), ...(d.sell ? { sell: d.sell } : {}), ...(!p.size && d.size ? { size: d.size } : {}) };
    products = products.map(x => (x.id === p.id ? next : x));
    let added = 0;
    d.moves.forEach((m, i) => {
      const ok = ISO.test(m?.date ?? '') && KINDS.has(m.kind)
        && (m.kind === 'price' || (Number.isInteger(m.qty) && m.qty >= (m.kind === 'count' ? 0 : 1) && m.qty <= 10000))
        && (m.kind === 'count' || (m.price > 0 && m.price < 1000))
        && (m.note == null || str(m.note, 40));
      if (!ok) throw new Error(`Napačen vpis ${i + 1} pri izdelku ${d.name}.`);
      const id = `u-${d.key}-${i}`;
      if (ids.has(id)) return;
      ids.add(id);
      out.push({ id, date: m.date, pid: next.id, kind: m.kind, ...(m.qty != null ? { qty: m.qty } : {}), ...(m.price != null ? { price: round2(m.price) } : {}), ...(m.note ? { note: m.note.trim() } : {}) });
      added++;
    });
    summary.push({ name: next.name, created, added });
  }
  return { products, moves: out, summary };
}
