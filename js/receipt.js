// Branje računa iz besedila, ki ga prebere OCR na napravi. Brez dostopa do brskalnika, da se da preizkusiti.

import { normalize, matchRule } from './categorize.js';
import { classify } from './products.js';

// Znesek: 12,34 ali 1.234,56 (OCR včasih vrine presledek ob vejici). Lahko z minusom (popust).
const AMOUNT = /(-\s?)?(\d{1,3}(?:[.\s]\d{3})*|\d+)\s?[,.]\s?(\d{2})(?!\d)/g;
// Vrstice, ki niso postavke (vsote, davki, plačilo, zvestoba). Primerja se z normaliziranim besedilom.
const NOT_ITEM = /datum|skupaj|za placilo|placilo|placano|znesek|total|suma|ddv|osnova|davek|davcn|stopnja|neto|bruto|gotovina|vracilo|drobiz|prejeto|kartic|maestro|visa|mastercard|debit|zoi|eor|blagajn|racun st|st\. racuna|tock|prihran|ugodnost|saldo|tel\.|www\.|d\.o\.o|d\.d\./;
const TOTAL_KEYS = [/skupaj za placilo/, /za placilo/, /znesek racuna/, /^skupaj\b/, /\btotal\b/, /\bskupaj\b/, /\bznesek\b/, /\bsuma\b/];
const END_OF_ITEMS = /za placilo|^skupaj\b|\btotal\b|znesek racuna/;
// Datumi in ure niso zneski (10.11.2026 bi se sicer prebral kot 10,11).
const DATE_TIME = /\b\d{1,2}\s?[./-]\s?\d{1,2}\s?[./-]\s?\d{2,4}\b|\b\d{1,2}:\d{2}(:\d{2})?\b/g;

/** Vsi zneski v vrstici kot števila. */
export function amountsIn(line) {
  return [...line.replace(DATE_TIME, ' ').matchAll(AMOUNT)].map(m => {
    const whole = m[2].replace(/[.\s]/g, '');
    return (m[1] ? -1 : 1) * Number(`${whole}.${m[3]}`);
  });
}

const round2 = v => Math.round(v * 100) / 100;

function findDate(lines, today) {
  for (const line of lines) {
    for (const m of line.matchAll(/(\d{1,2})\s?[./-]\s?(\d{1,2})\s?[./-]\s?(\d{4}|\d{2})(?!\d)/g)) {
      const d = +m[1], mo = +m[2];
      let y = +m[3];
      if (y < 100) y += 2000;
      if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2000) continue;
      const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (iso <= today) return iso;
    }
  }
  return null;
}

function findTotal(lines) {
  for (const key of TOTAL_KEYS) {
    for (let i = 0; i < lines.length; i++) {
      const text = normalize(lines[i]);
      if (!key.test(text) || /ddv|osnova|davek|prihran/.test(text)) continue;
      // Znesek je lahko v isti vrstici ali v naslednji.
      const here = amountsIn(lines[i]).filter(v => v > 0);
      if (here.length) return here.at(-1);
      const next = lines[i + 1] && amountsIn(lines[i + 1]).filter(v => v > 0);
      if (next?.length && !/[a-z]{3}/.test(normalize(lines[i + 1]).replace(/eur/g, ''))) return next.at(-1);
    }
  }
  return null;
}

function findPayment(lines) {
  const text = normalize(lines.join(' '));
  // Najprej gotovina: »Pika kartica« ipd. je kartica zvestobe, ne plačilna.
  if (/gotovina|drobiz/.test(text)) return 'cash';
  if (/placilna kartica|placilo s kartico|kartica\s*[:=]?\s*\d|maestro|visa|mastercard|debit|contactless|brezstik|apple pay|google pay|revolut/.test(text)) return 'card';
  return null;
}

const titleCase = s => s.replace(/\S+/g, w => (w.length <= 3 && w === w.toUpperCase() ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()));

const cleanStore = line => titleCase(line
  .replace(/[\s,]+d\.\s?[od]\.(\s?o\.)?.*$/i, '')
  .replace(/[^\p{L}\d&.' -]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 40);
const storeName = (line, hit) => (hit.builtin ? (hit.pattern.length <= 3 ? hit.pattern.toUpperCase() : titleCase(hit.pattern)) : cleanStore(line));

/**
 * Trgovina iz glave računa. `rules`: tvoja pravila (dajo tudi kategorijo),
 * `names`: znana imena trgovin (samo za ime, ker si privzete kategorije morda izbrisal).
 */
function findStore(lines, rules, names) {
  const head = lines.slice(0, 8);
  for (const line of head) {
    const hit = matchRule(line, rules);
    if (hit) return { name: storeName(line, hit), categoryId: hit.categoryId };
  }
  for (const line of head) {
    const hit = matchRule(line, names);
    if (hit) return { name: storeName(line, hit), categoryId: null };
  }
  const first = head.find(l => (l.match(/\p{L}/gu) ?? []).length >= 3);
  return { name: first ? cleanStore(first) : '', categoryId: null };
}

/**
 * Ime postavke brez količine, cene na enoto in davčne oznake.
 * Velikost pakiranja (»60G«, »156 G«, »0,5 L«) ostane: po njej se računa cena na kg ali l.
 */
export function cleanItemName(text) {
  return text
    .replace(AMOUNT, ' ')
    .replace(/\b\d+([.,]\d+)?\s*(x|kos|kom)\b/gi, ' ')
    .replace(/\s[xX*]\s/g, ' ')
    .replace(/\s[A-E]\s*$/, '')
    .replace(/[|_=~*#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ključ za zapomnitev kategorije postavke (brez številk, ker se teže in cene spreminjajo). */
const UNITS = new Set(['x', 'kos', 'kom', 'kg', 'g', 'l', 'ml', 'cl', 'dl']);
export const itemKey = name => normalize(cleanItemName(name)).replace(/[^a-z ]/g, ' ').split(' ')
  .filter(w => w.length >= 2 && !UNITS.has(w)).join(' ');

// Količina v vrstici: »1,000 KOS x 1,99«, »0,532 kg x 3,99«, »2 x 1,09«.
const QTY = /(\d+(?:[.,]\d{1,3})?)\s*(kos|kom|kg)?\s*[x*]\s*(\d+[.,]\d{2})(?!\d)/i;

/** Količina iz vrstice: { qty (kosov), kg (teža) } ali {}. */
export function qtyOf(line) {
  const m = String(line).match(QTY);
  if (!m) return {};
  const n = Number(m[1].replace(',', '.'));
  if (!(n > 0)) return {};
  if (/kg/i.test(m[2] ?? '') || !Number.isInteger(n)) return { kg: Math.round(n * 1000) / 1000 };
  return n > 1 && n < 100 ? { qty: n } : {};
}

// ---------- Stolpci v vrstici postavke ----------
// Računi imajo v vrstici količino, ceno na enoto, popust in znesek v različnem vrstnem redu:
//   Spar:     »DONUT PIZZA   2   1,59   0,60   2,58 B«   (količina, cena, popust, znesek)
//   Mercator: »3,69   8   29,52« in »-20,76%   2,89   3   6,87«   (cena, količina, znesek; popust v %)
// Pravo razlago prepoznam po računu: količina × cena − popust = znesek.

const NUM = /^(-?)(\d{1,4})(?:[.,](\d{1,3}))?(%?)[A-E]?$/i;
const close = (a, b) => Math.abs(a - b) <= 0.015;

/** Številke v delu vrstice: { v, dec (število decimalk), pct }. Besede in drugo ignorira. */
export function numbersIn(text) {
  const out = [];
  for (const tok of String(text).replace(/(\d)\s?,\s?(\d)/g, '$1,$2').replace(/(\d)\s+%/g, '$1%').split(/\s+/)) {
    const m = tok.match(NUM);
    if (!m) continue;
    out.push({ v: (m[1] ? -1 : 1) * Number(`${m[2]}.${m[3] ?? 0}`), dec: m[3]?.length ?? 0, pct: !!m[4] });
  }
  return out;
}

/**
 * Razlaga vrstice: katera številka je količina, cena na enoto in popust, da se izide znesek `total`.
 * Vrne { qty?, kg?, unit, disc } ali null, če se nič ne izide.
 */
export function explainLine(nums, total) {
  const pct = nums.find(n => n.pct);
  const rest = nums.filter(n => !n.pct);
  // Znesek je zadnja številka z dvema decimalkama, enaka `total`; pred njim so kandidati.
  let end = rest.length - 1;
  while (end >= 0 && !(rest[end].dec === 2 && close(rest[end].v, total))) end--;
  const before = rest.slice(0, Math.max(0, end));
  const qtys = before.filter(n => (n.dec === 0 && n.v >= 1 && n.v < 100) || (n.dec === 3 && n.v > 0 && n.v < 50));
  const units = before.filter(n => n.dec === 2 && n.v > 0);
  for (const q of qtys) {
    // »2,000 KOS« je količina v kosih, »0,532« teža (enako kot qtyOf).
    const shape = q.dec === 3 && !Number.isInteger(q.v) ? { kg: q.v } : q.v > 1 ? { qty: q.v } : {};
    for (const u of units) {
      const gross = q.v * u.v;
      if (pct) {
        if (close(round2(gross * (1 - Math.abs(pct.v) / 100)), total)) return { ...shape, unit: u.v, disc: round2(gross - total) };
        continue;
      }
      if (close(gross, total)) return { ...shape, unit: u.v, disc: 0 };
      for (const d of units) if (d !== u && close(gross - d.v, total)) return { ...shape, unit: u.v, disc: d.v };
    }
  }
  return null;
}

/** Ime iz vrstice z več stolpci: del pred prvim razmikom (≥ 2 presledka), če ima črke. */
function nameSegment(line) {
  const segs = line.split(/\s{2,}/);
  // Osamljena majhna številka na koncu imena je količina iz sosednjega stolpca (»BRESK.0 1«), ne del imena.
  if (segs.length > 1 && (segs[0].match(/\p{L}/gu) ?? []).length >= 3) return segs[0].replace(/\s+\d{1,2}$/, '');
  // Brez razmikov (npr. ročno prepisano): odreži številke in davčno oznako na koncu.
  return line.replace(/(\s+(-?[\d.,]+%?[A-E]?|[A-E]))+\s*$/i, '');
}

// Vrstica s samo količino, brez zneska (Lidl, Hofer: »3 x 0,22« pod ali nad imenom, znesek je v vrstici z imenom).
const QTY_ONLY = /^(\d+(?:[.,]\d{1,3})?)\s*(kos|kom|kg)?\s*[x*]\s*(\d+[.,]\d{2})\s*(?:eur|€)?\s*[A-E]?$/i;

/** { qty } ali { kg } iz vrstice s samo količino, če se izide z zneskom `amount`; sicer null. */
function qtyLineFits(m, amount) {
  const n = Number(m[1].replace(',', '.')), unit = Number(m[3].replace(',', '.'));
  if (!(n > 0) || !close(n * unit, amount)) return null;
  if (/kg/i.test(m[2] ?? '') || !Number.isInteger(n)) return { kg: Math.round(n * 1000) / 1000 };
  return n > 1 ? { qty: n } : {};
}

function findItems(lines) {
  const items = [];
  let pendingName = '';
  let pendingQty = null; // »3 x 0,22« pred imenom
  let started = false;
  for (const raw of lines) {
    const line = raw.trim();
    const text = normalize(line);
    if (!line) continue;
    const qm = line.match(QTY_ONLY);
    if (qm) {
      const last = items.at(-1);
      const fit = last && last.qty == null && last.kg == null ? qtyLineFits(qm, last.amount) : null;
      if (fit) Object.assign(last, fit);
      else pendingQty = qm;
      continue;
    }
    // Po vsoti so samo še plačilo, davki in noga računa.
    if (started && END_OF_ITEMS.test(text)) break;
    const amounts = amountsIn(line);
    if (NOT_ITEM.test(text)) { pendingName = ''; continue; }
    const letters = (cleanItemName(line).match(/[a-zčšžćđ]/gi) ?? []).length;
    if (!amounts.length) {
      // Vrstica z imenom, cena je v naslednji (npr. Mercator: »1,000 KOS x 1,99   1,99 C«).
      if (letters >= 3) pendingName = cleanItemName(line);
      continue;
    }
    const amount = amounts.at(-1);
    const head = letters >= 3 ? nameSegment(line) : '';
    let name = head ? cleanItemName(head) : pendingName;
    pendingName = '';
    if (!name) continue;
    if (amount < 0 || /popust|akcija|znizan/.test(text)) {
      // Popust zmanjša prejšnjo postavko, da se vsota ujema, in se zapiše kot prihranek.
      if (items.length) {
        const last = items.at(-1);
        last.amount = round2(last.amount - Math.abs(amount));
        last.disc = round2((last.disc ?? 0) + Math.abs(amount));
      }
      continue;
    }
    if (amount === 0 || amount > 5000) continue;
    started = true;
    const ex = explainLine(numbersIn(line.slice(head.length)), amount);
    let extra = ex ? { ...(ex.qty && { qty: ex.qty }), ...(ex.kg && { kg: ex.kg }), ...(ex.disc > 0 && { disc: ex.disc }) } : qtyOf(line);
    if (pendingQty && extra.qty == null && extra.kg == null) extra = { ...extra, ...(qtyLineFits(pendingQty, amount) ?? {}) };
    pendingQty = null;
    items.push({ name: name.slice(0, 60), amount, ...extra });
  }
  return items;
}

/**
 * Prebere račun. Vrne trgovino, datum, skupni znesek, način plačila in postavke.
 * `itemRules`: zapomnjene kategorije postavk {ključ: categoryId}.
 */
export function parseReceipt(text, { rules = [], names = [], itemRules = {}, today = new Date().toISOString().slice(0, 10) } = {}) {
  // Razmike med stolpci (≥ 2 presledka) ohranim kot tri presledke: po njih se loči ime od številk.
  // Znak za množenje (»3×«, Lidl) bralnik vrne kot ×; računam z navadnim x.
  const lines = String(text ?? '').split(/\r?\n/).map(l => l.replace(/[×✕✖]/g, 'x').replace(/\t/g, '   ').replace(/ {3,}/g, '   ').trim()).filter(Boolean);
  const store = findStore(lines, rules, names);
  const items = findItems(lines).map(i => ({ ...i, g: classify(i.name), categoryId: itemRules[itemKey(i.name)] ?? null }));
  const itemsSum = round2(items.reduce((s, i) => s + i.amount, 0));
  let total = findTotal(lines);
  if (total == null) total = itemsSum || Math.max(0, ...lines.flatMap(amountsIn));
  return {
    store: store.name,
    storeCategoryId: store.categoryId,
    date: findDate(lines, today),
    total: round2(total),
    payment: findPayment(lines),
    items,
    itemsSum,
    matches: items.length > 0 && Math.abs(itemsSum - total) < 0.015,
  };
}

/** Postavka, kot se shrani pri transakciji: ime, znesek ter (če so) skupina, količina, teža in popust. */
function itemRecord(i) {
  const r = { name: i.name, amount: i.amount, g: i.g ?? classify(i.name) };
  if (i.qty > 1) r.qty = i.qty;
  if (i.kg) r.kg = i.kg;
  if (i.disc > 0) r.disc = i.disc;
  if (typeof i.rtc === 'string' || i.rtc === false) r.rtc = i.rtc; // hladilnik RTC: id izdelka ali false (ni za hladilnik)
  return Object.fromEntries(Object.entries(r).filter(([, v]) => v != null));
}

// Neživila z računa iz trgovine z živili: predlog kategorije (če je v tvojih kategorijah).
const HOUSEHOLD = /cistil|pran|pomiv|papir|vreck|folij|brisac|mehcal|detergent|osvezil|razmasc|gobic|krpic|tablete za/;
/** Predlagana kategorija stroška za postavko glede na skupino (null = kot trgovina). */
export function suggestItemCategory(item, exists = () => true) {
  const pick = id => (exists(id) ? id : null);
  if (item.g === 'drogerija') return pick(HOUSEHOLD.test(normalize(item.name)) ? 'household' : 'care');
  if (item.g === 'zivali') return pick('other');
  if (item.g === 'drugo') return pick('home');
  return null;
}

/**
 * Iz pregledanega računa naredi transakcije: ena na kategorijo, da so stroški pravilno razporejeni.
 * Razlika do skupnega zneska (neprebrane postavke) gre v kategorijo trgovine.
 */
export function receiptTransactions({ store, date, total, account, currency, storeCategoryId, items }, receiptId) {
  const groups = new Map();
  const add = (categoryId, amount, item) => {
    const g = groups.get(categoryId) ?? { amount: 0, items: [] };
    g.amount = round2(g.amount + amount);
    if (item) g.items.push(item);
    groups.set(categoryId, g);
  };
  for (const i of items) if (i.amount) add(i.categoryId || storeCategoryId, i.amount, itemRecord(i));
  const rest = round2(total - [...groups.values()].reduce((s, g) => s + g.amount, 0));
  if (Math.abs(rest) >= 0.01) add(storeCategoryId, rest, null);
  return [...groups.entries()]
    .filter(([, g]) => Math.abs(g.amount) >= 0.01)
    .map(([categoryId, g]) => ({
      amount: -round2(g.amount),
      date,
      description: store || 'Račun',
      categoryId,
      categorySource: 'manual',
      account,
      currency,
      source: 'receipt',
      receiptId,
      items: g.items,
    }));
}

/** Ali je vrstica izpiska isto plačilo kot že vnesen račun (vsota vseh delov računa). */
export function receiptGroups(transactions) {
  const byId = new Map();
  for (const t of transactions) {
    if (t.source !== 'receipt' || !t.receiptId || t.account === 'Gotovina') continue;
    const g = byId.get(t.receiptId) ?? { id: t.receiptId, amount: 0, date: t.date, currency: t.currency };
    g.amount = round2(g.amount + t.amount);
    byId.set(t.receiptId, g);
  }
  return [...byId.values()];
}
