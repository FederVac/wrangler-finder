const APP_VERSION = '1.7.5';
const CACHE_NAME = 'wrangler-shell-v16';
const TILE_CACHE = 'wrangler-tiles-v16';

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './jeep3d.js',
  './app.js',
  './wrangler-sahara.glb',
  './compass-3d.glb',
  './user-fede.glb',
  './user-alice.glb',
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

// Controlled OTA update: precache shell on install bypassing browser HTTP disk cache (cache: 'reload')
// WITHOUT blind skipWaiting() so an active Home-screen session never swaps files mid-save;
// activates cleanly when user taps [Aggiorna].
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: 'reload' })))
    )
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter(
            (key) =>
              (key.startsWith('wrangler-shell-') ||
                key.startsWith('jeep-wrangler-shell-') ||
                key.startsWith('wrangler-tiles-') ||
                key.startsWith('jeep-wrangler-tiles-')) &&
              key !== CACHE_NAME &&
              key !== TILE_CACHE
          )
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

function fetchWithTimeout(request, timeoutMs = 3000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(request, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never cache live Firebase Realtime DB, pedestrian/road OSRM routing, or Nominatim reverse geocoding
  if (
    url.hostname.includes('firebasedatabase.app') ||
    url.hostname.includes('firebaseio.com') ||
    url.hostname.includes('nominatim.openstreetmap.org') ||
    url.hostname.includes('routing.openstreetmap.de') ||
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
    const isImmutable =
      url.pathname.endsWith('.glb') ||
      Array.from(IMMUTABLE_ASSETS).some((suffix) => url.pathname.endsWith(suffix));

    // Versioned cache-first (scoped to CACHE_NAME, ignoreSearch for ?v=15) for WebGL runtimes, Sculta .glb models & icons
    if (isImmutable) {
      event.respondWith(
        caches.open(CACHE_NAME).then(async (cache) => {
          const cached = await cache.match(request, { ignoreSearch: true });
          if (cached) return cached;
          const response = await fetch(new Request(request, { cache: 'reload' }));
          if (response && response.ok) {
            cache.put(request, response.clone());
          }
          return response;
        })
      );
      return;
    }

    // Network-first with cache: 'no-cache' (bypasses Chrome 10-min GitHub Pages max-age) & 3500ms timeout for core shell files
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const response = await fetchWithTimeout(new Request(request, { cache: 'no-cache' }), 3500);
          if (response && response.ok) {
            cache.put(request, response.clone());
          }
          return response;
        } catch {
          const cached =
            (await cache.match(request, { ignoreSearch: true })) ||
            (await caches.match(request, { ignoreSearch: true }));
          if (cached) return cached;
          return request.mode === 'navigate'
            ? caches.match('./index.html', { ignoreSearch: true })
            : Response.error();
        }
      })
    );
  }
});
