// Service worker: aplikacija deluje tudi brez povezave.
// Najprej poskusi omrežje (da dobiš novo verzijo), ob izpadu uporabi shranjeno kopijo.

const CACHE = 'stroski-v51';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/store.js', 'js/db.js', 'js/categorize.js', 'js/csv.js', 'js/xlsx.js', 'js/stats.js',
  'js/charts.js', 'js/ui.js', 'js/dialog.js', 'js/demo.js',
  'js/category-ui.js', 'js/recurring.js', 'js/subscriptions.js', 'js/views/subscriptions.js','js/work.js', 'js/views/work.js', 'js/assets.js', 'js/views/assets.js', 'js/invest.js', 'js/views/invest.js', 'js/stocks.js', 'js/views/stocks.js', 'js/receipt.js', 'js/ocr.js', 'js/paddle.js', 'js/views/receipt.js', 'js/deals.js', 'js/products.js', 'js/views/deals.js', 'js/pantry.js', 'js/views/pantry.js', 'js/views/shop-nav.js', 'js/shoplist.js', 'js/views/shoplist.js', 'js/catalog.js', 'js/views/catalog.js', 'js/shoptypes.js', 'js/theme.js', 'js/views/compare.js', 'js/rtc.js', 'js/views/rtc.js', 'js/views/push.js', 'js/simulate.js', 'js/statistics.js', 'js/quotes.js', 'js/views/quotes-sync.js', 'js/views/ticker-field.js', 'js/views/statistics.js', 'js/views/simulation.js', 'js/hofer.js', 'js/pdf.js', 'js/config.js', 'js/crypto.js', 'js/cloud.js', 'js/merge.js', 'js/sync.js',
  'js/nakupi.js', 'js/views/shop-settings.js', 'nakupi/', 'nakupi/index.html', 'nakupi/manifest.webmanifest', 'nakupi/icon.svg', 'nakupi/icon-192.png',
  'js/views/overview.js', 'js/views/transactions.js', 'js/views/import.js', 'js/views/settings.js', 'js/views/sync-card.js',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    // Modeli za branje računov (ocr-…, ~27 MB) ostanejo: so vezani na svojo verzijo, ne na verzijo aplikacije.
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && !k.startsWith('ocr-')).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(request)
      .then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(request, copy));
        }
        return res;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }).then(r => r ?? caches.match(new URL(request.url).pathname.includes('/nakupi/') ? 'nakupi/index.html' : 'index.html'))),
  );
});

// Obvestila o akcijah (pošilja jih dnevni workflow, scraper/alerts.mjs).
self.addEventListener('push', e => {
  let data = {};
  try { data = e.data?.json() ?? {}; } catch { data = { body: e.data?.text() }; }
  const nakupi = (data.url ?? '').startsWith('nakupi/');
  e.waitUntil(self.registration.showNotification(data.title ?? 'Akcije', {
    body: data.body ?? '',
    tag: data.tag ?? 'akcije',
    icon: nakupi ? 'nakupi/icon-192.png' : 'icons/icon-192.png',
    data: { url: new URL(data.url ?? '#/izdelki', self.registration.scope).href },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data?.url ?? self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const same = list.find(c => c.url.split('#')[0] === url.split('#')[0]);
    if (same) return same.navigate(url).then(c => (c ?? same).focus());
    return self.clients.openWindow(url);
  }));
});
