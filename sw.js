const CACHE_NAME = 'jeep-wrangler-shell-v7';
const TILE_CACHE = 'jeep-wrangler-tiles-v7';

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './jeep3d.js',
  './app.js',
  './manifest.webmanifest',
  './maplibre-gl.css',
  './maplibre-gl.js',
  './three.min.js',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './maskable-512.png',
  './apple-touch-icon.png',
  './favicon-32.png'
];

const IMMUTABLE_ASSETS = new Set([
  '/maplibre-gl.css',
  '/maplibre-gl.js',
  '/three.min.js',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/maskable-512.png',
  '/apple-touch-icon.png',
  '/favicon-32.png'
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== TILE_CACHE)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never cache live Firebase Realtime DB, OSRM Nearest, or Nominatim reverse geocoding
  if (
    url.hostname.includes('firebasedatabase.app') ||
    url.hostname.includes('firebaseio.com') ||
    url.hostname.includes('nominatim.openstreetmap.org') ||
    url.hostname.includes('router.project-osrm.org')
  ) {
    return;
  }

  // Stale-while-revalidate for OpenFreeMap vector tiles, styles, and glyphs
  if (
    url.hostname.includes('tiles.openfreemap.org') ||
    url.hostname.includes('basemaps.cartocdn.com') ||
    url.hostname.includes('tile.openstreetmap.org')
  ) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((response) => {
            if (response && (response.ok || response.type === 'opaque')) {
              cache.put(request, response.clone());
            }
            return response;
          })
          .catch(() => cached);
        return cached || networkPromise;
      })
    );
    return;
  }

  if (url.origin === self.location.origin) {
    const isImmutable = Array.from(IMMUTABLE_ASSETS).some((suffix) => url.pathname.endsWith(suffix));

    // Cache-first for heavy static WebGL runtimes & icons (0ms read on warm launch)
    if (isImmutable) {
      event.respondWith(
        caches.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((response) => {
            if (response && response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return response;
          });
        })
      );
      return;
    }

    // Stale-while-revalidate for app shell (instant startup even on weak garage cellular + background update)
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((response) => {
            if (response && response.ok) {
              cache.put(request, response.clone());
            }
            return response;
          })
          .catch(() => cached || cache.match('./index.html'));
        return cached || networkPromise;
      })
    );
  }
});
