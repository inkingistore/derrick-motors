const CACHE_NAME = 'derrick-motors-v1';
const urlsToCache = [
  '/',
  '/index.html',
  '/css/style.css',
  '/css/viewer.css',
  '/js/app.js',
  '/js/viewer.js',
  '/manifest.json',
  '/favicon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(urlsToCache))
  );
});

self.addEventListener('fetch', (event) => {
  event.respondWith(
    caches.match(event.request)
      .then((response) => response || fetch(event.request))
  );
});
