// Nakupi → Cene: isti izdelek iz različnih trgovin (vrste izdelkov), cena na kg, l ali kos in današnje akcije.
// Razvrstitev pripravi večerno opravilo Claude v oblaku (Supabase shop_types); aplikacija mu pošlje samo imena
// izdelkov z računov (shop_items) in tvoje izdelke iz knjižnice (shop_catalog), cene in primerjava ostanejo na napravi.

import { state, getSetting, saveSetting } from '../store.js';
import * as cloud from '../cloud.js';
import { purchases } from '../pantry.js';
import { compareTypes, newItemNames, productLinks, catalogForCloud } from '../shoptypes.js';
import { storeOf } from '../shoplist.js';
import { STORE_NAMES, isCurrent } from '../deals.js';
import { GROUP } from '../products.js';
import { availableDeals } from './deals.js';
import { shopHeader, bindShopHeader } from './shop-nav.js';
import { esc, money, todayISO } from '../ui.js';

const TYPES_KEY = 'shop-types';
// Privolitev za ta račun (shranjena v trezorju): brez nje imena izdelkov ne zapustijo naprave.
const optedIn = () => getSetting('shop-classify', { on: false }).on === true;
const fmtDay = iso => { const [, m, d] = iso.split('-'); return `${+d}. ${+m}.`; };
const storeName = s => STORE_NAMES[s] ?? s;
const per = basis => (basis === 'kos' ? '/kos' : `/${basis}`);

let types = (() => { try { return JSON.parse(localStorage.getItem(TYPES_KEY)); } catch { return null; } })();
let status = { busy: false, error: null, loaded: false };

/** Odločitve Claude v oblaku, katero ime z računa je kateri tvoj izdelek (zadnje naložene): { [itemKey]: { p, k } }. */
export const shopLinks = () => productLinks(types);

/** V ozadju osveži razvrstitev (npr. ob odprtju RTC); onChange, če je prišla nova. */
let lastRefresh = 0;
export async function refreshShopTypes(onChange) {
  if (!cloud.currentUser() || !optedIn() || Date.now() - lastRefresh < 10 * 60000) return;
  lastRefresh = Date.now();
  try {
    await syncShopNames();
    const next = await cloud.getShopTypes();
    if (JSON.stringify(next) === JSON.stringify(types)) return;
    types = next;
    try { localStorage.setItem(TYPES_KEY, JSON.stringify(types)); } catch { /* ni nujno */ }
    onChange?.();
  } catch (err) { console.warn('Razvrstitev izdelkov', err); }
}

const CATALOG_SENT = 'shop-catalog-sent';
/** Pošlje izdelke iz knjižnice, če so se spremenili (brez cen). Napaka (npr. tabela še ni nameščena) ne ustavi imen. */
async function syncCatalog() {
  const list = catalogForCloud(getSetting('catalog', { products: [] }).products);
  const sig = JSON.stringify(list);
  try { if (localStorage.getItem(CATALOG_SENT) === sig) return; } catch { /* ni nujno */ }
  try {
    await cloud.saveShopCatalog(list);
    try { localStorage.setItem(CATALOG_SENT, sig); } catch { /* ni nujno */ }
  } catch (err) { console.warn('Izdelki za razvrščanje', err); }
}
const open = new Set();

/**
 * Pošlje imena novih izdelkov z računov iz trgovin z živili (za večerno razvrščanje) in tvoje izdelke ter odstrani imena,
 * ki niso več med nakupi (račun iz restavracije, izbrisan račun). Kliče se ob shranjenem računu in ob odprtju Cen.
 */
export async function syncShopNames() {
  if (!cloud.currentUser() || !optedIn()) return 0;
  const list = purchases(state.transactions);
  const known = await cloud.getShopItemKeys();
  const fresh = newItemNames(list, known);
  if (fresh.length) await cloud.saveShopItems(fresh);
  const keep = new Set(list.map(p => p.key));
  const gone = [...known].filter(k => !keep.has(k));
  if (gone.length) await cloud.deleteShopItems(gone);
  await syncCatalog();
  return fresh.length;
}

async function refresh(view) {
  if (status.busy || !cloud.currentUser() || !optedIn()) return;
  status.busy = true;
  try {
    await syncShopNames();
    types = await cloud.getShopTypes();
    try { localStorage.setItem(TYPES_KEY, JSON.stringify(types)); } catch { /* ni nujno */ }
    status.error = null;
  } catch (err) {
    status.error = err.message;
  } finally {
    status.busy = false;
    status.loaded = true;
    if (location.hash.startsWith('#/cene')) renderCompare(view);
  }
}

function row(c) {
  const b = c.type.basis;
  const g = GROUP[c.type.g] ?? GROUP.drugo;
  const best = c.best;
  const deal = c.deals[0];
  const cheaperDeal = deal && best && deal.price < best.avg;
  const isOpen = open.has(c.id);
  return `
    <section class="card cmp" data-id="${esc(c.id)}">
      <button type="button" class="cmp-head" aria-expanded="${isOpen}">
        <span class="emoji-badge">${esc(g.emoji)}</span>
        <span class="tx-main"><span class="tx-desc">${esc(c.type.name)}</span>
          <span class="tx-meta">${c.count}× · ${c.stores.length} ${c.stores.length === 1 ? 'trgovina' : c.stores.length === 2 ? 'trgovini' : c.stores.length < 5 ? 'trgovine' : 'trgovin'}${best ? ` · najceneje ${esc(storeName(best.store))} ${esc(money(best.avg))}${per(b)}` : ''}</span></span>
        ${cheaperDeal ? `<span class="pill good">akcija ${esc(money(deal.price))}${per(b)}</span>` : ''}
      </button>
      ${isOpen ? `
      <div class="cmp-body">
        ${c.stores.length ? `<table class="cmp-table"><thead><tr><th>Trgovina</th><th>Povprečno</th><th>Zadnjič</th><th>Nakupov</th></tr></thead><tbody>
          ${c.stores.map((s, i) => `<tr${i === 0 && c.stores.length > 1 ? ' class="best"' : ''}><td>${esc(storeName(s.store))}</td><td>${esc(money(s.avg))}${per(b)}</td><td>${esc(money(s.last))} <small class="muted">${esc(fmtDay(s.lastDate))}</small></td><td>${s.count}</td></tr>`).join('')}
        </tbody></table>
        <details class="info"><summary>Kako deluje</summary><p>Povprečno = plačano (s popusti) ÷ količina. Zadnjič = redna cena ob zadnjem nakupu.</p></details>`
        : '<p class="muted small">Količine ni bilo mogoče razbrati iz imen, zato ni cene na enoto.</p>'}
        ${c.deals.length ? `<div class="sub-label">Zdaj v akciji</div>
          <ul class="cmp-deals">${c.deals.slice(0, 5).map(x => `<li><span>${esc(storeName(x.deal.s))}: ${esc(x.deal.n)}</span><b>${esc(money(x.price))}${per(b)}</b></li>`).join('')}</ul>` : ''}
      </div>` : ''}
    </section>`;
}

export function renderCompare(view) {
  const today = todayISO();
  const signedIn = Boolean(cloud.currentUser());
  const on = optedIn();
  if (signedIn && on && !status.loaded && !status.busy) refresh(view);
  const deals = availableDeals(today, () => { if (location.hash.startsWith('#/cene')) renderCompare(view); }).filter(d => isCurrent(d, today));
  const list = compareTypes(purchases(state.transactions), types, deals, { storeOf });
  const unsorted = types ? purchases(state.transactions).filter(p => !(p.key in (types.items ?? {}))).length : 0;

  view.innerHTML = `
    ${shopHeader('cene')}
    ${!signedIn ? '<p class="muted">Za primerjavo med trgovinami se prijavi (nastavitve → Sinhronizacija).</p>' : ''}
    ${signedIn ? `<label class="cmp-opt"><input type="checkbox" id="cmpOpt"${on ? ' checked' : ''}>
      <span>Razvrščaj moje izdelke vsak večer<br><small class="muted">Claude v oblaku dobi samo imena izdelkov z računov (npr. »PISC.FILE 500G«) in imena tvojih izdelkov iz Izdelkov. Združi jih v vrste in pove, katero ime je kateri tvoj izdelek in koliko kosov je v paketu. Cene, datumi in trgovine ostanejo šifrirani na napravi.</small></span></label>` : ''}
    ${status.error ? `<p class="bad small">${esc(status.error)}</p>` : ''}
    ${types?.note ? `<p class="small">🗂️ ${esc(types.note)} <span class="muted">(${esc(fmtDay(String(types.at ?? types.updatedAt).slice(0, 10)))})</span></p>` : ''}
    ${list.length ? list.map(row).join('') : signedIn && on && !status.busy ? `<p class="muted">${types ? 'Še ni razvrščenih nakupov.' : 'Izdelki z računov še niso razvrščeni. Razvrstijo se vsak večer.'}</p>` : ''}
    ${unsorted ? `<p class="muted small">${unsorted} nakupov še čaka na večerno razvrščanje.</p>` : ''}
    ${status.busy ? '<p class="muted small">Osvežujem …</p>' : ''}`;

  view.querySelectorAll('.cmp-head').forEach(b => b.addEventListener('click', () => {
    const id = b.closest('.cmp').dataset.id;
    if (open.has(id)) open.delete(id); else open.add(id);
    renderCompare(view);
  }));
  view.querySelector('#cmpOpt')?.addEventListener('change', async e => {
    await saveSetting({ id: 'shop-classify', on: e.target.checked });
    status.loaded = false;
    renderCompare(view);
  });
  bindShopHeader(view);
}
