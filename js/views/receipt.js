// Slikan račun: branje na napravi, pregled postavk in shranjevanje po kategorijah.

import { syncShopNames, shopLinks } from './compare.js';
import { state, allRules, accounts, saveTransactions, addRule, getSetting, saveSetting, BASE_CURRENCY } from '../store.js';
import { builtinRules, matchRule, FALLBACK_CATEGORY } from '../categorize.js';
import { parseReceipt, receiptTransactions, itemKey, suggestItemCategory } from '../receipt.js';
import { rtcMatch, rtcNewProduct } from '../rtc.js';
import { classify, storeOf } from '../products.js';
import { readReceipt, cropToContent } from '../ocr.js';
import { isPdf, readPdfReceipt } from '../pdf.js';
import { categoryOptions } from '../category-ui.js';
import { parseNumber } from '../csv.js';
import { esc, money, todayISO, toast, plural } from '../ui.js';

const dlg = document.getElementById('receiptDialog');
const form = document.getElementById('receiptForm');
const body = document.getElementById('receiptFields');
const saveBtn = document.getElementById('receiptSave');
let rowStore = null; // trgovina za samodejno oznako 🧊
let current = null; // { parsed, text, guessedCategory }

const fmt = v => (Number.isFinite(v) ? v.toFixed(2).replace('.', ',') : '');
const exists = id => id && state.categories.some(c => c.id === id && c.kind === 'expense');
const memory = () => getSetting('receipts', { items: {} });
// Hladilnik RTC samo v glavni aplikaciji (Nakupi za punco ga nimajo).
const rtcOn = () => !document.body.classList.contains('shop-only');
const catalog = () => getSetting('catalog', { products: [] }).products ?? [];
/** Izdelek hladilnika za postavko: odločitev Claude v oblaku za to ime, sicer pravila imena. */
function fridgeProduct(products, name, store) {
  const a = shopLinks()[itemKey(name)];
  if (a && 'p' in a) return products.find(p => p.id === a.p && p.rtc) ?? null;
  return rtcMatch(products, name, store);
}

function lastManualAccount() {
  const manual = state.transactions.filter(t => t.source === 'manual' && t.account);
  return manual.sort((a, b) => b.createdAt - a.createdAt)[0]?.account ?? 'Revolut';
}

/** Odpre okno, prebere sliko in pokaže, kar je našel. */
export async function scanReceipt(file) {
  current = null;
  saveBtn.disabled = true;
  body.innerHTML = `
    <div class="scan-progress">
      <p id="scanStatus">Pripravljam račun …</p>
      <div class="bar"><i id="scanBar" style="width:0%"></i></div>
      <p class="muted small">Račun se prebere kar na tvoji napravi, datoteka ne gre nikamor.</p>
    </div>`;
  dlg.showModal();
  const known = memory().items ?? {};
  const parse = text => parseReceipt(text, { rules: allRules(), names: builtinRules(), itemRules: known, today: todayISO() });
  const score = text => { const p = parse(text); return p.matches ? 2 : p.items.length && p.total ? 1 : 0; };
  let text, engine = 'pdf', fallbackReason;
  try {
    const progress = (p, label) => {
      const bar = document.getElementById('scanBar');
      if (bar) bar.style.width = `${Math.round(p * 100)}%`;
      const status = document.getElementById('scanStatus');
      if (status) status.textContent = label;
    };
    // Skeniran PDF: stran obrežem na račun, sicer so črke za bralnik premajhne.
    const ocr = async (img, onProgress, whole = true) => {
      const r = await readReceipt(img, onProgress, whole ? score : undefined);
      ({ engine, fallbackReason } = r);
      return r.text;
    };
    text = isPdf(file)
      ? await readPdfReceipt(file, progress, (canvas, onProgress, whole) => ocr(cropToContent(canvas), onProgress, whole))
      : await ocr(file, progress);
  } catch (err) {
    console.error(err);
    // Bralnik napake včasih vrne kot besedilo; pokaži jo, da se da ugotoviti vzrok.
    const why = typeof err === 'string' ? err : err?.message;
    body.innerHTML = `<p class="card error">Računa ni bilo mogoče prebrati.${why ? ` ${esc(why)}` : ''}</p>`;
    return;
  }
  if (!dlg.open) return; // zaprl si, preden je končal
  const parsed = parse(text);
  // Zapomnjena kategorija ima prednost; neživila (čistila, kozmetika) dobijo predlog.
  parsed.items.forEach(i => { if (!exists(i.categoryId)) i.categoryId = suggestItemCategory(i, exists); });
  const guessed = exists(parsed.storeCategoryId) ? parsed.storeCategoryId
    : exists(matchRule(parsed.store, allRules())?.categoryId) ? matchRule(parsed.store, allRules()).categoryId : FALLBACK_CATEGORY.expense;
  const account = parsed.payment === 'cash' ? 'Gotovina' : parsed.payment === 'card' ? 'Revolut' : lastManualAccount();
  current = { parsed, text, guessed, engine, fallbackReason };
  render({ ...parsed, date: parsed.date ?? todayISO(), account, storeCategoryId: guessed });
}

// Količina, teža in popust z računa gredo s postavko naprej (niso za urejanje).
const extraOf = i => JSON.stringify(Object.fromEntries(['qty', 'kg', 'disc'].filter(k => i[k]).map(k => [k, i[k]])));

function itemRow(i) {
  return `
    <div class="rc-item" data-extra="${esc(extraOf(i))}">
      <input class="rc-name" value="${esc(i.name)}" aria-label="Postavka" autocomplete="off">
      <input class="rc-amount" value="${esc(fmt(i.amount))}" inputmode="decimal" aria-label="Znesek">
      <select class="rc-cat" aria-label="Kategorija"><option value="">kot trgovina</option>${categoryOptions(i.categoryId, ['expense'])}</select>
      ${rtcOn() ? `<button type="button" class="icon-btn rc-rtc" aria-pressed="${!!(i.name && fridgeProduct(catalog(), i.name, rowStore))}" aria-label="Za hladilnik RTC" title="Za hladilnik RTC">🧊</button>` : ''}
      <button type="button" class="icon-btn rc-del" aria-label="Odstrani postavko"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>`;
}

function render(r) {
  rowStore = storeOf(r.store ?? '');
  const list = accounts();
  if (r.account && !list.includes(r.account)) list.push(r.account);
  const nothing = !r.total && !r.items.length;
  body.innerHTML = `
    ${current?.engine === 'tesseract' ? `<p class="card hint">Prebrano z rezervnim bralnikom, ki je manj natančen${current.fallbackReason ? ` (${esc(current.fallbackReason)})` : ''}. Preveri zneske.</p>` : ''}
    ${nothing ? '<p class="card hint">Zneskov ni bilo mogoče najti. Pri sliki poskusi bližje in ostreje na ravni podlagi, ali vpiši sam.</p>' : ''}
    <label class="field">Trgovina<input name="store" value="${esc(r.store)}" placeholder="npr. Mercator" autocomplete="off"></label>
    <div class="row2">
      <label class="field">Datum<input type="date" name="date" value="${esc(r.date)}"></label>
      <label class="field">Plačano z<select name="account">${list.map(a => `<option${a === r.account ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
    </div>
    <div class="row2">
      <label class="field">Skupaj na računu<input name="total" value="${esc(fmt(r.total))}" inputmode="decimal" autocomplete="off"></label>
      <label class="field">Kategorija trgovine<select name="storeCat">${categoryOptions(r.storeCategoryId, ['expense'])}</select></label>
    </div>
    <section class="rc-items">
      <div class="sub-label">Postavke${r.items.length ? '' : ' (ni najdenih, lahko jih dodaš)'}</div>
      <div id="rcList">${r.items.map(itemRow).join('')}</div>
      <button type="button" class="btn ghost" id="rcAdd">＋ Dodaj postavko</button>
      <p class="muted small" id="rcSum"></p>
    </section>
    <details class="rc-raw"><summary>Prebrano besedilo</summary><pre>${esc(current?.text ?? '')}</pre></details>`;
  saveBtn.disabled = false;
  updateSum();
}

const safeJson = s => { try { return JSON.parse(s || '{}'); } catch { return {}; } };

function readItems() {
  return [...body.querySelectorAll('.rc-item')].map(row => ({
    ...safeJson(row.dataset.extra),
    name: row.querySelector('.rc-name').value.trim(),
    amount: Math.round(parseNumber(row.querySelector('.rc-amount').value) * 100) / 100,
    categoryId: row.querySelector('.rc-cat').value || null,
    forRtc: row.querySelector('.rc-rtc')?.getAttribute('aria-pressed') === 'true',
  }));
}

function updateSum() {
  const out = document.getElementById('rcSum');
  if (!out) return;
  const items = readItems().filter(i => Number.isFinite(i.amount));
  const total = parseNumber(form.elements.total.value);
  const sum = Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100;
  const groups = new Set(items.map(i => i.categoryId || form.elements.storeCat.value));
  if (!items.length) { out.textContent = Number.isFinite(total) && total > 0 ? `Shranim en strošek: ${money(total)}.` : ''; return; }
  const diff = Number.isFinite(total) ? Math.round((total - sum) * 100) / 100 : 0;
  const split = groups.size > 1 ? ` Razdelim na ${plural(groups.size, ['kategorijo', 'kategoriji', 'kategorije', 'kategorij'])}.` : '';
  out.innerHTML = Math.abs(diff) < 0.01
    ? `✓ Postavke se ujemajo z računom (${esc(money(sum))}).${esc(split)}`
    : `Postavke skupaj ${esc(money(sum))}, račun ${esc(money(total))}. Razlika ${esc(money(diff))} gre v kategorijo trgovine.${esc(split)}`;
}

body.addEventListener('input', updateSum);
body.addEventListener('change', updateSum);
body.addEventListener('click', e => {
  const fridge = e.target.closest('.rc-rtc');
  if (fridge) fridge.setAttribute('aria-pressed', String(fridge.getAttribute('aria-pressed') !== 'true'));
  if (e.target.closest('.rc-del')) { e.target.closest('.rc-item').remove(); updateSum(); }
  if (e.target.closest('#rcAdd')) {
    document.getElementById('rcList').insertAdjacentHTML('beforeend', itemRow({ name: '', amount: NaN, categoryId: null }));
    document.getElementById('rcList').lastElementChild.querySelector('.rc-name').focus();
  }
});
document.getElementById('receiptClose').addEventListener('click', () => dlg.close());

form.addEventListener('submit', async e => {
  e.preventDefault();
  if (!current) return;
  const f = form.elements;
  const items = readItems().filter(i => Number.isFinite(i.amount) && i.amount !== 0);
  const sum = Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100;
  let total = parseNumber(f.total.value);
  if (!Number.isFinite(total) || total <= 0) total = sum;
  if (!(total > 0)) {
    f.total.setCustomValidity('Vpiši znesek, npr. 12,50');
    f.total.reportValidity();
    f.total.addEventListener('input', () => f.total.setCustomValidity(''), { once: true });
    return;
  }
  const store = f.store.value.trim();
  const storeCategoryId = f.storeCat.value;
  // Hladilnik RTC: označena postavka gre z nabavno ceno v zalogo izdelka (nov izdelek, če ga še ni).
  // Neoznačena, ki bi se sicer samodejno ujemala, dobi false (ni za hladilnik, npr. zase).
  let products = catalog();
  const added = [];
  if (rtcOn()) {
    for (const i of items) {
      const match = i.name ? fridgeProduct(products, i.name, storeOf(store)) : null;
      if (i.forRtc && i.name) {
        let p = match;
        if (!p) {
          p = rtcNewProduct(i.name, itemKey(i.name) || i.name.toLowerCase(), `p${Date.now().toString(36)}${added.length}`);
          products = [...products, p];
          added.push(p);
        }
        i.rtc = p.id;
      } else if (match) i.rtc = false;
    }
  }
  const list = receiptTransactions({
    store, date: f.date.value || todayISO(), total, account: f.account.value, currency: BASE_CURRENCY, storeCategoryId,
    items: items.map(({ forRtc, ...i }) => ({ ...i, name: i.name || 'Postavka', g: classify(i.name) })),
  }, crypto.randomUUID());
  dlg.close();
  if (added.length) await saveSetting({ id: 'catalog', products });
  await saveTransactions(list);
  const fridge = items.filter(i => typeof i.rtc === 'string').length;

  // Zapomni si kategorije postavk za naslednjič.
  const known = { ...(memory().items ?? {}) };
  let learned = false;
  for (const i of items) {
    const key = itemKey(i.name);
    if (!key) continue;
    if (i.categoryId && known[key] !== i.categoryId) { known[key] = i.categoryId; learned = true; }
    if (!i.categoryId && known[key]) { delete known[key]; learned = true; }
  }
  if (learned) await saveSetting({ id: 'receipts', items: known });
  syncShopNames().catch(err => console.warn('Imena izdelkov za razvrščanje', err)); // ni nujno, poskusi znova ob odprtju Cen
  // Trgovina z novo kategorijo postane pravilo (velja tudi za uvoz izpiska).
  if (store.length >= 3 && storeCategoryId !== current.guessed) await addRule(store, storeCategoryId);

  const saved = list.length > 1 ? `Shranjeno: ${plural(list.length, ['strošek', 'stroška', 'stroški', 'stroškov'])} po kategorijah` : 'Račun shranjen';
  toast(fridge ? `${saved} · 🧊 v hladilnik RTC: ${plural(fridge, ['postavka', 'postavki', 'postavke', 'postavk'])}${added.length ? ` (novi izdelki: ${added.map(p => p.name).join(', ')})` : ''}` : saved);
});
