// Skupna glava zavihka Nakupi: podzavihki Shramba, Akcije, Seznam, Izdelki, Cene (in RTC samo v glavni aplikaciji)
// ter gumb za slikanje računa.

import { scanReceipt } from './receipt.js';

const LAST_KEY = 'shop-tab';
export const SHOP_TABS = [
  { route: 'zaloga', label: 'Shramba', icon: '🧺' },
  { route: 'akcije', label: 'Akcije', icon: '🏷️' },
  { route: 'seznam', label: 'Seznam', icon: '📝' },
  { route: 'izdelki', label: 'Izdelki', icon: '📚' },
  { route: 'cene', label: 'Cene', icon: '⚖️' },
  { route: 'rtc', label: 'RTC', icon: '🧊', main: true }, // hladilnik v službi: ne v Nakupih za punco
];
const tabs = () => SHOP_TABS.filter(t => !t.main || !document.body.classList.contains('shop-only'));

/** Zadnji odprti podzavihek (za gumb Nakupi v meniju). */
export function lastShopTab() {
  try { return tabs().some(t => t.route === localStorage.getItem(LAST_KEY)) ? localStorage.getItem(LAST_KEY) : 'zaloga'; } catch { return 'zaloga'; }
}

export function shopHeader(active) {
  try { localStorage.setItem(LAST_KEY, active); } catch { /* ni nujno */ }
  return `
    <header class="page-head"><h1>Nakupi</h1>
      <span class="head-btns"><label class="round-btn big" title="Slikaj račun"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg><input type="file" accept="image/*" capture="environment" class="shop-scan" aria-label="Slikaj račun" hidden></label>
      <label class="round-btn big" title="Uvozi račun v PDF"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 13h6M9 17h6"/></svg><input type="file" accept="application/pdf,.pdf" class="shop-scan" aria-label="Uvozi račun v PDF" hidden></label></span>
    </header>
    <nav class="subtabs" aria-label="Nakupi">
      ${tabs().map(t => `<a href="#/${t.route}"${t.route === active ? ' class="on" aria-current="page"' : ''}>${t.icon} ${t.label}</a>`).join('')}
    </nav>`;
}

export function bindShopHeader(view) {
  // Podzavihki so na telefonu vrsta, ki se pomika vstran: izbrani naj bo viden.
  const on = view.querySelector('.subtabs a.on');
  if (on) on.parentElement.scrollLeft = on.offsetLeft - (on.parentElement.clientWidth - on.offsetWidth) / 2;
  view.querySelectorAll('.shop-scan').forEach(input => input.addEventListener('change', e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) scanReceipt(file);
  }));
}
