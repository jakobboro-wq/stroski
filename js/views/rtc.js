// Nakupi → RTC: hladilnik v službi. Samo v glavni aplikaciji (ne v Nakupih za punco).
// Izdelki so iz knjižnice (Izdelki) z oznako rtc; nakupi pridejo z računov, vlaganja, cene in štetja vpišeš tu.

import { state, getSetting, saveSetting } from '../store.js';
import { productOffers, productSummary, withPieceSize } from '../catalog.js';
import { rtcLots, rtcStatus, rtcTotals, applyImport, uniformPrice, rtcProfit } from '../rtc.js';
import { purchases } from '../pantry.js';
import { storeOf } from '../shoplist.js';
import { STORE_NAMES } from '../deals.js';
import { availableDeals } from './deals.js';
import { shopLinks, refreshShopTypes } from './compare.js';
import { shopHeader, bindShopHeader } from './shop-nav.js';
import { esc, money, signedMoney, monthLabel, plural, todayISO, toast, ask } from '../ui.js';
import { moneySplit } from '../theme.js';

const bigMoney = v => { const { main, rest } = moneySplit(v); return `${esc(main)}<small>${esc(rest)}</small>`; };

const PCS = ['kos', 'kosa', 'kosi', 'kosov'];
const open = new Set();
const forms = new Map(); // izdelek → odprt obrazec (in, count, price, buy)

/** En obrazec za vpis, polja v eni vrstici. */
function formHtml(kind, today, suggestIn, priceIn) {
  const date = `<label class="field">Dan<input name="date" type="date" value="${today}" max="${today}" required></label>`;
  const qty = label => `<label class="field">${label}<input name="qty" inputmode="numeric" required></label>`;
  const price = (label, v) => `<label class="field">${label}<input name="price" inputmode="decimal" value="${esc(priceText(v))}" required></label>`;
  const body = {
    in: [date, qty('Kosov'), price('Cena na tablici', suggestIn)],
    count: [date, qty('Kosov v hladilniku')],
    price: [date, price('Nova cena', priceIn)],
    buy: [date, qty('Kosov'), price('€/kos', null)],
  }[kind];
  return `<form data-kind="${kind}"><div class="rtc-fields">${body.join('')}</div><button class="btn primary">Vpiši</button></form>`;
}
const fmtDay = iso => { const [, m, d] = iso.split('-'); return `${+d}. ${+m}.`; };
const store = s => (s ? STORE_NAMES[s] ?? s : '');
const num = v => { const n = Number(String(v ?? '').replace(',', '.').replace(/[^\d.]/g, '')); return Number.isFinite(n) ? n : NaN; };
const numText = v => (v != null ? String(v).replace('.', ',') : '');
const priceText = v => (v != null ? v.toFixed(2).replace('.', ',') : '');
const newId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

const catalog = () => (getSetting('catalog', { products: [] }).products ?? []).map(p => ({ ...p, variant: p.variant ?? [] }));
const saveCatalog = list => saveSetting({ id: 'catalog', products: list });
const ledger = () => ({ margin: 20, moves: [], overrides: {}, ...getSetting('rtc', {}) });
const saveLedger = changes => saveSetting({ ...ledger(), ...changes, id: 'rtc' });

const KIND = { in: 'vložil', count: 'preštel', price: 'cena na tablici', buy: 'nakup brez računa' };

/** Zdajšnja akcija v trgovini (cena na kos, če ima izdelek velikost) ali null. */
function dealNow(product, deals, today) {
  const offers = productOffers(product, { deals }, today);
  const p = withPieceSize(product, offers);
  const s = productSummary(p, offers, today);
  return s.now && p.size ? s.now : null;
}

/** Predlog cene izdelka: povprečna nabavna vrednost njegove zaloge (doma + hladilnik), navzgor na 0,10 €. */
const suggestOf = s => uniformPrice([s])?.price ?? (s.lastCost != null ? uniformPrice([{ home: 1, homeValue: s.lastCost, fridgeEst: 0, fridgeValue: 0 }])?.price : null);

function card(c) {
  const { p, s, deal, tip } = c;
  const isOpen = open.has(p.id);
  const base = s.homeCost ?? s.lastCost;
  const pills = [
    tip != null && `<span class="pill">predlog ${esc(money(tip))}</span>`,
    deal && base != null && deal.eq < base * 0.97 && `<span class="pill good">v trgovini ${esc(money(deal.eq))}</span>`,
  ].filter(Boolean);
  const meta = [
    `doma ${s.home}`,
    `v hladilniku ${s.counted && s.fridgeEst !== s.fridge ? '~' : ''}${s.fridgeEst}`,
    s.price != null && `na tablici ${money(s.price)}`,
  ].filter(Boolean).join(' · ');
  return `
    <section class="card cmp" data-id="${esc(p.id)}">
      <button type="button" class="cmp-head" aria-expanded="${isOpen}">
        <span class="emoji-badge">🧊</span>
        <span class="tx-main"><span class="tx-desc">${esc(p.name)}${p.size ? ` <span class="muted">${esc(p.size)}</span>` : ''}</span>
          <span class="tx-meta">${esc(meta)}</span></span>
        ${pills.join('')}
      </button>
      ${isOpen ? body(c) : ''}
    </section>`;
}

function body({ p, s, deal, tip }) {
  const today = todayISO();
  const base = s.homeCost ?? s.lastCost;
  const facts = [
    base != null ? `Nabavna cena: <b>${esc(money(base))}/kos</b>${s.homeCost != null ? ' (kosi doma)' : ' (zadnji nakup)'}${s.avgCost != null && s.avgCost !== base ? `, povprečno ${esc(money(s.avgCost))}` : ''}.` : 'Nabavna cena še ni znana: slikaj račun ali vpiši nakup brez računa.',
    tip != null ? `Predlog cene: <b>${esc(money(tip))}</b> (povprečna nabavna vrednost tvoje zaloge ${esc(plural(s.home + s.fridgeEst, PCS))}, zaokroženo navzgor)${s.price != null ? `, na tablici ${esc(money(s.price))}` : ''}.` : '',
    s.counted ? `V hladilniku: ${s.fridgeEst !== s.fridge ? `ocena <b>~${esc(s.fridgeEst)}</b>` : `<b>${esc(s.fridge)}</b>`} (zadnje štetje ${esc(fmtDay(s.counted.date))}: ${esc(s.counted.qty)}${s.fridge !== s.counted.qty ? `, od takrat vloženih ${esc(s.fridge - s.counted.qty)}` : ''}).` : s.loads.length ? `V hladilniku: ${esc(s.fridge)} vloženih, še nič preštetih.` : '',
    s.rate != null ? `Prodaja: ${esc(numText(s.rate))} kosov na teden${s.weeksLeft != null ? `, zaloge v hladilniku za ~${s.weeksLeft < 2 ? esc(plural(Math.max(1, Math.round(s.weeksLeft * 7)), ['dan', 'dneva', 'dni', 'dni'])) : `${esc(numText(Math.round(s.weeksLeft)))} tednov`}` : ''}.` : s.loads.length ? 'Hitrost prodaje bo znana po prvem štetju.' : '',
    s.sold ? `Prodanih ${esc(plural(s.sold, PCS))} za ${esc(money(s.revenue))}, zaslužek <b>${esc(money(s.profit))}</b>.` : '',
    deal ? `🏷️ Zdaj v akciji: ${esc(store(deal.s))} ${esc(money(deal.eq))}/kos${deal.to ? ` do ${esc(fmtDay(deal.to))}` : ''}${base != null && deal.eq < base * 0.97 ? ' – ceneje od tvoje nabavne, splača se nakupiti.' : '.'}` : '',
    s.noCost ? `Brez računa: ${esc(plural(s.noCost, PCS))} (vložil si več, kot je kosov na računih), za zaslužek štejejo po povprečni nabavni ceni${s.avgCost != null ? ` ${esc(money(s.avgCost))}` : ''}. Preveri »Kosov« pri nakupih spodaj (npr. 8 v paketu) ali vpiši nakup brez računa.` : '',
  ].filter(Boolean);
  const moves = [...s.loads, ...s.counts, ...ledger().moves.filter(m => m.pid === p.id && (m.kind === 'price' || m.kind === 'buy'))]
    .sort((a, b) => b.date.localeCompare(a.date));
  const suggestIn = tip ?? s.price;
  return `
    <div class="cmp-body">
      ${facts.map(f => `<p class="small">${f}</p>`).join('')}
      <div class="actions rtc-acts">
        ${[['in', 'Vložil', '➕'], ['count', 'Preštel', '🔢'], ['price', 'Cena', '🏷️'], ['buy', 'Nakup', '🛒']].map(([k, label, ico]) => `<button type="button" class="action${forms.get(p.id) === k ? ' on' : ''}" data-form="${k}"><i>${ico}</i>${label}</button>`).join('')}
      </div>
      ${forms.has(p.id) ? `<div class="rtc-forms">${formHtml(forms.get(p.id), today, suggestIn, suggestIn)}</div>` : ''}
      <div class="sub-label">Nakupi z računov</div>
      ${s.lots.filter(l => l.src === 'receipt').length ? `<table class="cmp-table"><thead><tr><th>Dan</th><th>Račun</th><th>Kosov</th><th>€/kos</th></tr></thead><tbody>
        ${s.lots.filter(l => l.src === 'receipt').map(l => `<tr><td>${esc(fmtDay(l.date))}</td><td>${esc(store(l.store))}<br><small class="muted">${esc(l.name)}</small></td>
          <td><input class="rtc-pcs" data-line="${esc(l.id)}" inputmode="numeric" value="${l.pcs}" aria-label="Kosov za hladilnik"></td><td>${esc(money(l.cost))}</td></tr>`).join('')}
      </tbody></table><p class="muted small">Kosov 0 = nakup ni za hladilnik (npr. zase). Ime izdelka in iskalne besede urediš v 📚 Izdelki.</p>`
        : '<p class="muted small">Na slikanih računih še ni tega izdelka. Ko slikaš račun, tapni 🧊 pri postavki.</p>'}
      ${moves.length ? `<div class="sub-label">Vpisi</div><ul class="rtc-moves">${moves.map(m => `<li><span>${esc(fmtDay(m.date))} · ${esc(KIND[m.kind])}${m.qty != null ? ` ${esc(plural(m.qty, PCS))}` : ''}${m.price ? ` · ${esc(money(m.price))}` : ''}${m.note ? ` · ${esc(m.note)}` : ''}${m.kind === 'count' && m.sold ? ` <small class="muted">(prodanih ${m.sold})</small>` : ''}${m.kind === 'in' && m.cost != null ? ` <small class="muted">(nabavna ${esc(money(m.cost))})</small>` : ''}</span>
        <button type="button" class="btn ghost small" data-del="${esc(m.id)}" aria-label="Izbriši vpis">✕</button></li>`).join('')}</ul>` : ''}
      <button type="button" class="btn ghost small danger" data-remove="${esc(p.id)}">Odstrani iz hladilnika RTC</button>
    </div>`;
}

/** Koda za uvoz (base64url JSON) ali cela povezava z ?uvoz=. */
function decodeImport(text) {
  const code = String(text).trim().replace(/^.*[?&]uvoz=/, '').replace(/[^A-Za-z0-9_-]/g, '');
  const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
}

let importing = false;
async function runImport(text) {
  if (importing) return;
  importing = true;
  try {
    let data;
    try { data = decodeImport(text); } catch { throw new Error('Koda za uvoz ni berljiva.'); }
    const res = applyImport(catalog(), ledger().moves, data);
    const lines = res.summary.map(x => `${x.name}${x.created ? ' (nov izdelek)' : ''}: ${plural(x.added, ['nov vpis', 'nova vpisa', 'novi vpisi', 'novih vpisov'])}`);
    if (!res.summary.some(x => x.added || x.created)) { toast('Ti vpisi so že uvoženi.'); return; }
    if (!(await ask(`Uvozim v hladilnik RTC? ${lines.join(' · ')}`, { yes: 'Uvozi' }))) return;
    res.summary.forEach(x => { const p = res.products.find(q => q.name === x.name); if (p) open.add(p.id); }); // pred shranjevanjem, da se prikažejo odprte
    await saveCatalog(res.products);
    await saveLedger({ moves: res.moves });
    toast('Uvoženo');
  } catch (err) {
    toast(err.message);
  } finally {
    importing = false;
  }
}

/** Seštevalnik zaslužka: skupaj, po mesecih, po izdelkih in koliko še prinese zaloga. */
function profitCard(P) {
  return `
    <section class="card">
      <div class="card-head"><h2>💰 Zaslužek</h2></div>
      <p class="rtc-profit ${P.total < 0 ? 'bad' : 'good'}">${esc(signedMoney(P.total))}</p>
      <p class="muted small">Prodanih ${esc(plural(P.sold, PCS))} za ${esc(money(P.revenue))} · še v zalogi ${esc(signedMoney(P.ahead))} po trenutnih cenah</p>
      ${P.months.length ? `<table class="cmp-table"><thead><tr><th>Mesec</th><th>Prodanih</th><th>Prodaja</th><th>Zaslužek</th></tr></thead><tbody>
        ${P.months.map(m => `<tr><td>${esc(monthLabel(m.month))}</td><td>${m.sold}</td><td>${esc(money(m.revenue))}</td><td>${esc(signedMoney(m.profit))}</td></tr>`).join('')}
      </tbody></table>` : ''}
      ${P.products.length > 1 ? `<p class="small">${P.products.map(x => `${esc(x.name)}: ${esc(signedMoney(x.profit))} (${esc(plural(x.sold, PCS))})`).join(' · ')}</p>` : ''}
      <details class="info"><summary>Kako je izračunano</summary><p>Prodaja se pokaže ob štetju, zato zaslužek šteje na dan štetja. »Še v zalogi« je zaslužek, če vse, kar imaš, prodaš po ceni na tablici.</p></details>
    </section>`;
}

export function renderRtc(view, params) {
  const code = params?.get?.('uvoz');
  if (code) { location.replace('#/rtc'); runImport(code); return; }
  const today = todayISO();
  const rerender = () => { if (location.hash.startsWith('#/rtc')) renderRtc(view); };
  const L = ledger();
  const all = catalog();
  const mine = all.filter(p => p.rtc);
  const buys = purchases(state.transactions);
  const deals = availableDeals(today, rerender);
  refreshShopTypes(rerender); // odločitve Claude v oblaku (katero ime z računa je kateri izdelek), v ozadju
  const assigned = shopLinks();
  const list = mine.map(p => {
    // Velikost kosa: iz izdelka, sicer iz ponudb (»Pingui 30 g«), da se paket razdeli na kose.
    const sized = p.size ? p : withPieceSize(p, productOffers(p, { deals, purchases: buys, storeOf, assigned }, today));
    const lots = rtcLots(sized, buys, { storeOf, assigned, overrides: L.overrides, moves: L.moves, from: p.rtcFrom ?? '' });
    const s = rtcStatus(sized, lots, L.moves, { margin: 0, today });
    return { p: sized, s, deal: dealNow(p, deals, today), tip: suggestOf(s) };
  });
  const t = rtcTotals(list.map(c => c.s));
  const U = uniformPrice(list.map(c => c.s));
  const P = rtcProfit(list.map(c => ({ name: c.p.name, s: c.s })), null);
  const others = all.filter(p => !p.rtc);

  view.innerHTML = `
    ${shopHeader('rtc')}
    <section class="card rtc-top">
      <div class="rtc-head"><span class="emoji-badge tinted" style="--c:#1fb6d9">🧊</span>
        <span class="tx-main"><span class="tx-desc">Hladilnik RTC</span><span class="tx-meta">${list.length && U ? `${esc(plural(U.pcs, PCS))} na zalogi · ${esc(plural(list.length, ["izdelek", "izdelka", "izdelki", "izdelkov"]))}` : 'Izdelki, ki jih nosiš v hladilnik v službi'}</span></span></div>
      ${U ? `<div class="rtc-big"><span>Vrednost zaloge</span><b class="big-money">${bigMoney(t.stock)}</b><span>povprečno ${esc(money(U.value / U.pcs))}/kos · enotna cena bi bila ${esc(money(U.price))}</span></div>` : ''}
      ${others.length ? `<div class="rtc-add"><select id="rtcPick" aria-label="Izdelek iz knjižnice"><option value="">Dodaj izdelek iz knjižnice …</option>${others.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.size ? ` ${esc(p.size)}` : ''}</option>`).join('')}</select>
        <button type="button" class="btn small" id="rtcAdd">Dodaj</button></div>` : ''}
      <details class="info"><summary>Kako deluje</summary>
        <p>Nakupi: ko slikaš račun, pri postavki tapni 🧊. Postavka gre z nabavno ceno v zalogo (iz katerekoli trgovine); če izdelka še ni, ga doda. Postavke izdelkov, ki so že tu, so označene same – odznači, če je nakup zase.</p>
        <p>Predlog cene pri izdelku = povprečna nabavna cena njegove zaloge (doma in v hladilniku), zaokroženo navzgor na 0,10 €. Ko kupiš ceneje ali dražje, se premakne sam. Ceno na tablici vpišeš z gumbom Cena.</p>
        <p>Prodano se izračuna iz štetij: vloženo − preštetih kosov. Nabavna cena gre po vrstnem redu nakupov (najprej najstarejši kosi).</p>
        <p>1 kos = toliko, kot prodaš naenkrat: pri Kinder Buenu en paketek 43 g (2 palčki), zato je »3 x 43 g« 3 kosi.</p>
        <p>Novega izdelka ni v seznamu? Najprej ga poišči in shrani v <a href="#/izdelki">📚 Izdelki</a>, z velikostjo kosa (npr. »43 g«).</p>
      </details>
      <details class="info rtc-import"><summary>Uvozi vpise (koda)</summary>
        <textarea id="rtcCode" rows="3" placeholder="Prilepi kodo ali povezavo za uvoz"></textarea>
        <button type="button" class="btn small" id="rtcImport">Uvozi</button></details>
    </section>
    ${list.length ? profitCard(P) : ''}
    ${list.map(c => card(c)).join('')}`;

  bindShopHeader(view);
  view.querySelectorAll('.cmp-head').forEach(b => b.addEventListener('click', () => {
    const id = b.closest('.cmp').dataset.id;
    if (open.has(id)) open.delete(id); else open.add(id);
    rerender();
  }));
  view.querySelector('#rtcImport').addEventListener('click', () => runImport(view.querySelector('#rtcCode').value));
  view.querySelector('#rtcAdd')?.addEventListener('click', async () => {
    const id = view.querySelector('#rtcPick').value;
    if (!id) return;
    await saveCatalog(catalog().map(p => (p.id === id ? { ...p, rtc: true } : p)));
    open.add(id);
  });
  view.querySelectorAll('[data-form]').forEach(b => b.addEventListener('click', () => {
    const pid = b.closest('.cmp').dataset.id;
    if (forms.get(pid) === b.dataset.form) forms.delete(pid); else forms.set(pid, b.dataset.form);
    rerender();
    view.querySelector(`.cmp[data-id="${CSS.escape(pid)}"] .rtc-forms input[name=qty], .cmp[data-id="${CSS.escape(pid)}"] .rtc-forms input[name=price]`)?.focus();
  }));
  view.querySelectorAll('.rtc-forms form').forEach(f => f.addEventListener('submit', async e => {
    e.preventDefault();
    const pid = f.closest('.cmp').dataset.id;
    const kind = f.dataset.kind;
    const qty = f.qty ? Math.round(num(f.qty.value)) : null;
    const price = f.price ? Math.round(num(f.price.value) * 100) / 100 : null;
    if (f.qty && !(kind === 'count' ? qty >= 0 : qty > 0)) { toast('Vpiši število kosov.'); return; }
    if (f.price && !(price > 0)) { toast('Vpiši ceno.'); return; }
    const date = f.date?.value || today;
    if (date > today) { toast('Dan ne more biti v prihodnosti.'); return; }
    forms.delete(pid); // po vpisu se obrazec zapre
    const move = { id: newId(), date, pid, kind, ...(qty != null ? { qty } : {}), ...(price != null ? { price } : {}) };
    await saveLedger({ moves: [...ledger().moves, move] });
    // Cena na tablici je tudi prodajna cena v Izdelkih (zaslužek pri akcijah).
    if (kind === 'in' || kind === 'price') await saveCatalog(catalog().map(p => (p.id === pid ? { ...p, sell: price } : p)));
    toast('Vpisano');
  }));
  view.querySelectorAll('.rtc-pcs').forEach(input => input.addEventListener('change', async () => {
    const n = Math.round(num(input.value));
    if (!(n >= 0)) { toast('Vpiši število kosov.'); return; }
    await saveLedger({ overrides: { ...ledger().overrides, [input.dataset.line]: n } });
  }));
  view.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    if (!(await ask('Izbrišem ta vpis?', { yes: 'Izbriši', danger: true }))) return;
    await saveLedger({ moves: ledger().moves.filter(m => m.id !== b.dataset.del) });
  }));
  view.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', async () => {
    if (!(await ask('Odstranim izdelek iz hladilnika RTC? Vpisi ostanejo shranjeni, izdelek ostane v knjižnici.', { yes: 'Odstrani', danger: true }))) return;
    await saveCatalog(catalog().map(p => (p.id === b.dataset.remove ? { ...p, rtc: false } : p)));
  }));
}
