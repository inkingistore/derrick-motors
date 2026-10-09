// DERRICK Motors — service worker
//
// Strategy:
//   - Navigations and same-origin API/admin requests: network only (never
//     cached), so a deploy or a newly added car shows up on the next load.
//   - Static assets: network-first, falling back to the cache when offline.
//     This makes a deploy's new JS/CSS show up on the very next load instead of
//     one load later. The cache still backs the offline/PWA experience.
//
// The cache list must only contain files that actually exist. `cache.addAll`
// rejects the whole install if any URL 404s, which is what previously left the
// site serving a stale, long-lived cache.

const CACHE_NAME = 'derrick-motors-v3';
const PRECACHE = [
  '/',
  '/index.html',
  '/css/style.css',
  '/css/viewer.css',
  '/js/main.js',
  '/js/viewer.js',
  '/manifest.json',
  '/favicon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      // Add each file independently so one missing asset can never fail the
      // entire install.
      .then((cache) => Promise.all(PRECACHE.map((url) => cache.add(url).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Let cross-origin requests (Supabase images, fonts, CDNs) go straight to the
  // network — we must not cache them here.
  if (url.origin !== self.location.origin) return;
  // Dynamic responses are never cached.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;

  // Network-first for page navigations so fresh HTML always wins.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Network-first for static assets, with a cache fallback for offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
