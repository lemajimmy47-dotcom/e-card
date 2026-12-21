/* EVENTCARD Clean Self-Healing Service Worker
 * - Keeps the app 100% installable as a PWA (manifest + valid fetch handler + icons).
 * - NEVER precaches HTML/JS/CSS bundles or /api/* responses, so returning browsers
 *   (Chrome, Firefox, Brave, Safari) NEVER get trapped on stale versions or fail auth.
 * - On activation, deletes any legacy Workbox / navigation caches and reloads open
 *   tabs ONCE so users stuck on old bundles recover automatically without Incognito.
 */

const STATIC_CACHE = 'ec-static-assets-v3';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      let deletedLegacy = false;
      try {
        const keys = await caches.keys();
        for (const key of keys) {
          if (key !== STATIC_CACHE) {
            const isLegacyBundleCache =
              key.indexOf('workbox-precache') !== -1 ||
              key.indexOf('pages-navigation-cache') !== -1 ||
              key.indexOf('precache') !== -1;
            await caches.delete(key);
            if (isLegacyBundleCache) {
              deletedLegacy = true;
            }
          }
        }
      } catch {}

      await self.clients.claim();

      if (deletedLegacy) {
        try {
          const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
          for (const client of clients) {
            if (client && typeof client.navigate === 'function' && client.url) {
              client.navigate(client.url).catch(() => {});
            }
          }
        } catch {}
      }
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Always bypass SW for API calls, version checks, SW files, and manifests
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/version.json' ||
    url.pathname === '/sw.js' ||
    url.pathname === '/dev-sw.js' ||
    url.pathname === '/registerSW.js' ||
    url.pathname.endsWith('.webmanifest')
  ) {
    return;
  }

  // Never serve cached HTML, JS, or CSS bundles — always fetch fresh from network
  if (
    req.mode === 'navigate' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.mjs') ||
    url.pathname.endsWith('.css')
  ) {
    return;
  }

  // Lightweight cache-first for static icons and Google Fonts only
  const isStaticAsset =
    (url.origin === self.location.origin && /\.(png|jpg|jpeg|svg|ico|woff|woff2)$/i.test(url.pathname)) ||
    url.origin === 'https://fonts.googleapis.com' ||
    url.origin === 'https://fonts.gstatic.com';

  if (isStaticAsset) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh && (fresh.status === 200 || fresh.type === 'opaque')) {
          cache.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      }).catch(() => fetch(req))
    );
  }
});
