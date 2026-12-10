// Nakupi → RTC: hladilnik v službi. Samo v glavni aplikaciji (ne v Nakupih za punco).
// Izdelki so iz knjižnice (Izdelki) z oznako rtc; nakupi pridejo z računov, vlaganja, cene in štetja vpišeš tu.

import { state, getSetting, saveSetting } from '../store.js';
import { productOffers, productSummary, withPieceSize } from '../catalog.js';
import { rtcLots, rtcStatus, rtcTotals, applyImport, uniformPrice, rtcProfit } from '../rtc.js';
import { purchases } from '../pantry.js';
import { storeOf } from '../shoplist.js';
import { STORE_NAMES } from '../deals.js';
import { availableDeals } from './deals.js';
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

const differs = (s, U) => U && s.price != null && Math.abs(s.price - U.price) >= 0.005;

function card(c, U) {
  const { p, s, deal } = c;
  const isOpen = open.has(p.id);
  const base = s.homeCost ?? s.lastCost;
  const pills = [
    differs(s, U) && `<span class="pill bad">nastavi ${esc(money(U.price))}</span>`,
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
      ${isOpen ? body(c, U) : ''}
    </section>`;
}

function body({ p, s, deal }, U) {
  const today = todayISO();
  const base = s.homeCost ?? s.lastCost;
  const facts = [
    base != null ? `Nabavna cena: <b>${esc(money(base))}/kos</b>${s.homeCost != null ? ' (kosi doma)' : ' (zadnji nakup)'}${s.avgCost != null && s.avgCost !== base ? `, povprečno ${esc(money(s.avgCost))}` : ''}.` : 'Nabavna cena še ni znana: slikaj račun ali vpiši nakup brez računa.',
    differs(s, U) ? `Na tablici je ${esc(money(s.price))}, enotna cena je <b>${esc(money(U.price))}</b>.` : '',
    s.counted ? `V hladilniku: ${s.fridgeEst !== s.fridge ? `ocena <b>~${esc(s.fridgeEst)}</b>` : `<b>${esc(s.fridge)}</b>`} (zadnje štetje ${esc(fmtDay(s.counted.date))}: ${esc(s.counted.qty)}${s.fridge !== s.counted.qty ? `, od takrat vloženih ${esc(s.fridge - s.counted.qty)}` : ''}).` : s.loads.length ? `V hladilniku: ${esc(s.fridge)} vloženih, še nič preštetih.` : '',
    s.rate != null ? `Prodaja: ${esc(numText(s.rate))} kosov na teden${s.weeksLeft != null ? `, zaloge v hladilniku za ~${s.weeksLeft < 2 ? esc(plural(Math.max(1, Math.round(s.weeksLeft * 7)), ['dan', 'dneva', 'dni', 'dni'])) : `${esc(numText(Math.round(s.weeksLeft)))} tednov`}` : ''}.` : s.loads.length ? 'Hitrost prodaje bo znana po prvem štetju.' : '',
    s.sold ? `Prodanih ${esc(plural(s.sold, PCS))} za ${esc(money(s.revenue))}, zaslužek <b>${esc(money(s.profit))}</b>.` : '',
    deal ? `🏷️ Zdaj v akciji: ${esc(store(deal.s))} ${esc(money(deal.eq))}/kos${deal.to ? ` do ${esc(fmtDay(deal.to))}` : ''}${base != null && deal.eq < base * 0.97 ? ' – ceneje od tvoje nabavne, splača se nakupiti.' : '.'}` : '',
    s.noCost ? `Brez nabavne cene: ${esc(plural(s.noCost, PCS))} (vložil si več, kot je kosov na računih; slikaj račun ali vpiši nakup brez računa).` : '',
  ].filter(Boolean);
  const moves = [...s.loads, ...s.counts, ...ledger().moves.filter(m => m.pid === p.id && (m.kind === 'price' || m.kind === 'buy'))]
    .sort((a, b) => b.date.localeCompare(a.date));
  const suggestIn = U?.price ?? s.price;
  return `
    <div class="cmp-body">
      ${facts.map(f => `<p class="small">${f}</p>`).join('')}
      <div class="actions rtc-acts">
        ${[['in', 'Vložil', '➕'], ['count', 'Preštel', '🔢'], ['price', 'Cena', '🏷️'], ['buy', 'Nakup', '🛒']].map(([k, label, ico]) => `<button type="button" class="action${forms.get(p.id) === k ? ' on' : ''}" data-form="${k}"><i>${ico}</i>${label}</button>`).join('')}
      </div>
      ${forms.has(p.id) ? `<div class="rtc-forms">${formHtml(forms.get(p.id), today, suggestIn, U?.price ?? s.price)}</div>` : ''}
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
function profitCard(P, U) {
  return `
    <section class="card">
      <div class="card-head"><h2>💰 Zaslužek</h2></div>
      <p class="rtc-profit ${P.total < 0 ? 'bad' : 'good'}">${esc(signedMoney(P.total))}</p>
      <p class="muted small">Prodanih ${esc(plural(P.sold, PCS))} za ${esc(money(P.revenue))} · še v zalogi ${esc(signedMoney(P.ahead))}${U ? ` po ${esc(money(U.price))}` : ''}</p>
      ${P.months.length ? `<table class="cmp-table"><thead><tr><th>Mesec</th><th>Prodanih</th><th>Prodaja</th><th>Zaslužek</th></tr></thead><tbody>
        ${P.months.map(m => `<tr><td>${esc(monthLabel(m.month))}</td><td>${m.sold}</td><td>${esc(money(m.revenue))}</td><td>${esc(signedMoney(m.profit))}</td></tr>`).join('')}
      </tbody></table>` : ''}
      ${P.products.length > 1 ? `<p class="small">${P.products.map(x => `${esc(x.name)}: ${esc(signedMoney(x.profit))} (${esc(plural(x.sold, PCS))})`).join(' · ')}</p>` : ''}
      <details class="info"><summary>Kako je izračunano</summary><p>Prodaja se pokaže ob štetju, zato zaslužek šteje na dan štetja. »Še v zalogi« je zaslužek, če vse, kar imaš, prodaš po enotni ceni.</p></details>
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
  const list = mine.map(p => {
    const lots = rtcLots(p, buys, { storeOf, overrides: L.overrides, moves: L.moves, from: p.rtcFrom ?? '' });
    return { p, s: rtcStatus(p, lots, L.moves, { margin: 0, today }), deal: dealNow(p, deals, today) };
  });
  const t = rtcTotals(list.map(c => c.s));
  const U = uniformPrice(list.map(c => c.s));
  const toSet = U ? list.filter(c => differs(c.s, U)) : [];
  const P = rtcProfit(list.map(c => ({ name: c.p.name, s: c.s })), U?.price ?? null);
  const others = all.filter(p => !p.rtc);

  view.innerHTML = `
    ${shopHeader('rtc')}
    <section class="card rtc-top">
      <div class="rtc-head"><span class="emoji-badge tinted" style="--c:#1fb6d9">🧊</span>
        <span class="tx-main"><span class="tx-desc">Hladilnik RTC</span><span class="tx-meta">${list.length && U ? `${esc(plural(U.pcs, PCS))} na zalogi · vredno ${esc(money(t.stock))}` : 'Izdelki, ki jih nosiš v hladilnik v službi'}</span></span></div>
      ${U ? `<div class="rtc-big"><span>Cena za vse</span><b class="big-money">${bigMoney(U.price)}</b></div>
        ${toSet.length ? `<div class="rtc-alert"><span>Na tablici nastavi <b>${esc(money(U.price))}</b>: ${esc(toSet.map(c => c.p.name).join(', '))}</span><button type="button" class="btn small primary" id="rtcSetAll">Nastavil sem</button></div>` : ''}` : ''}
      ${others.length ? `<div class="rtc-add"><select id="rtcPick" aria-label="Izdelek iz knjižnice"><option value="">Dodaj izdelek iz knjižnice …</option>${others.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.size ? ` ${esc(p.size)}` : ''}</option>`).join('')}</select>
        <button type="button" class="btn small" id="rtcAdd">Dodaj</button></div>` : ''}
      <details class="info"><summary>Kako deluje</summary>
        <p>Nakupi: ko slikaš račun, pri postavki tapni 🧊. Postavka gre z nabavno ceno v zalogo (iz katerekoli trgovine); če izdelka še ni, ga doda. Postavke izdelkov, ki so že tu, so označene same – odznači, če je nakup zase.</p>
        <p>Cena za vse = povprečna nabavna cena zaloge, ki jo še imaš (doma in v hladilniku), zaokroženo navzgor na 0,10 €. Ko kupiš ceneje ali dražje, se premakne sama.</p>
        <p>Prodano se izračuna iz štetij: vloženo − preštetih kosov. Nabavna cena gre po vrstnem redu nakupov (najprej najstarejši kosi).</p>
        <p>1 kos = toliko, kot prodaš naenkrat: pri Kinder Buenu en paketek 43 g (2 palčki), zato je »3 x 43 g« 3 kosi.</p>
        <p>Novega izdelka ni v seznamu? Najprej ga poišči in shrani v <a href="#/izdelki">📚 Izdelki</a>, z velikostjo kosa (npr. »43 g«).</p>
      </details>
      <details class="info rtc-import"><summary>Uvozi vpise (koda)</summary>
        <textarea id="rtcCode" rows="3" placeholder="Prilepi kodo ali povezavo za uvoz"></textarea>
        <button type="button" class="btn small" id="rtcImport">Uvozi</button></details>
    </section>
    ${list.length ? profitCard(P, U) : ''}
    ${list.map(c => card(c, U)).join('')}`;

  bindShopHeader(view);
  view.querySelectorAll('.cmp-head').forEach(b => b.addEventListener('click', () => {
    const id = b.closest('.cmp').dataset.id;
    if (open.has(id)) open.delete(id); else open.add(id);
    rerender();
  }));
  view.querySelector('#rtcImport').addEventListener('click', () => runImport(view.querySelector('#rtcCode').value));
  view.querySelector('#rtcSetAll')?.addEventListener('click', async () => {
    const ids = new Set(toSet.map(c => c.p.id));
    const moves = toSet.map(c => ({ id: newId(), date: today, pid: c.p.id, kind: 'price', price: U.price }));
    await saveLedger({ moves: [...ledger().moves, ...moves] });
    await saveCatalog(catalog().map(p => (ids.has(p.id) ? { ...p, sell: U.price } : p)));
    toast('Vpisano');
  });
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
