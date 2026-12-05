// [PWA 20261205] MOSCH service worker: network-first for the app shell and icons; never caches /api.
// [TIMELINE 20261205] begin: bump cache so clients pick up the Ouroboros header
const CACHE = 'mosch-shell-v9'; // [TORUS-CLEAN 20261205] [OUROBOROS-R1 20261205] v9: cycle entries + live caption
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/favicon.svg', '/ouroboros.js'];
// [TIMELINE 20261205] end
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const req = e.request; const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return; // /api always straight to the network
  e.respondWith(fetch(req).then((res) => {
    if (res.ok && (req.mode === 'navigate' || SHELL.includes(url.pathname))) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? '/' : req, copy)); }
    return res;
  }).catch(() => caches.match(req.mode === 'navigate' ? '/' : req).then((r) => r || Response.error())));
});
