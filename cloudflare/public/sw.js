/* Task360 service worker: makes the app installable and shows a friendly page when offline.
 * Deliberately conservative: everything is fetched from the network first, so people always see
 * live data and the latest version after a deploy. Task data, sign-in and API calls are never
 * cached; only the app's own styles, scripts and icons are kept as an offline fallback. */
const CACHE = 'task360-static-v2';
const OFFLINE = '/offline'; // Cloudflare serves public/offline.html at /offline (it redirects the .html address)
const PRECACHE = [OFFLINE, '/app/css/styles.css', '/icons/icon-192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Pages (the hub, sign-in): always live; offline → the offline page.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
    return;
  }
  // App files and icons: network first, keep a copy for offline.
  if (url.pathname.startsWith('/app/') || url.pathname.startsWith('/icons/')) {
    e.respondWith(fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req)));
  }
  // Everything else (API, attachments, sign-in) goes straight to the network, never cached.
});
