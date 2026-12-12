// 離線外殼：程式與星表先存起來；雲端資料（data/tle.json、space.json）走「先上網、失敗才用快取」
const V = 'sky-v1';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/sky.js', 'js/calc.js', 'js/sats.js', 'js/stories.js',
  'lib/astronomy.browser.min.js', 'lib/satellite.min.js', 'lib/leaflet.js', 'lib/leaflet.css', 'lib/images/marker-icon.png', 'lib/images/marker-icon-2x.png', 'lib/images/marker-shadow.png',
  'data/catalog.json', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const isData = /\/data\/(tle|space)\.json$/.test(u.pathname);
  const isApp = /\.(html|js|css)$/.test(u.pathname) || u.pathname.endsWith('/');
  if (isData || isApp) {
    // 先上網（拿最新版），沒網路才用快取
    e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(V).then(ca => ca.put(isData ? u.pathname : e.request, c)); } return r; })
      .catch(() => caches.match(isData ? u.pathname : e.request, { ignoreSearch: true })));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request).then(res => { if (res.ok) { const c = res.clone(); caches.open(V).then(ca => ca.put(e.request, c)); } return res; })));
});
