/**
 * Canvas Studio standalone offline cache.
 *
 * Scope: /src/. The worker precaches the standalone application shell, CSS and
 * every ESM module used by the standalone app (plus the embedding demo assets).
 * Online requests refresh the cache; offline requests fall back to cached files
 * and navigation falls back to index.html so reloads still open the editor.
 */

const CACHE_NAME = 'canvas-studio-offline-v1';

const PRECACHE_URLS = [
  './',
  './index.html',
  './embed-demo.html',
  './css/style.css',
  './css/embed.css',
  './js/app.js',
  './js/bootstrap.js',
  './js/config.js',
  './js/encoding.js',
  './js/exporter.js',
  './js/floating-windows.js',
  './js/history.js',
  './js/image.js',
  './js/layer-move-engine.js',
  './js/layers.js',
  './js/offline.js',
  './js/opfs-store.js',
  './js/palette.js',
  './js/presets.js',
  './js/profile.js',
  './js/psd.js',
  './js/renderer.js',
  './js/selection-engine.js',
  './js/selection-rotate.js',
  './js/selection.js',
  './js/settings.js',
  './js/stroke-engine.js',
  './js/stroke.js',
  './js/svg-text.js',
  './js/text-engine.js',
  './js/tone.js',
  './js/ui.js',
  './js/view-rotation.js',
  './js/widget-api.js',
  './js/widget-template.js',
  './js/zoom.js',
];

const SW_URL = self.location.href;
const SCOPE_PATH = new URL('./', SW_URL).pathname;

function precacheUrl(rawUrl) {
  return new URL(rawUrl, SW_URL).href;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(PRECACHE_URLS.map(async (rawUrl) => {
      const url = precacheUrl(rawUrl);
      const response = await fetch(url, { cache: 'reload' });
      if (!response.ok) {
        throw new Error(`Offline cache could not fetch ${url} (${response.status})`);
      }
      await cache.put(url, response.clone());
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => name.startsWith('canvas-studio-offline-') && name !== CACHE_NAME)
        .map((name) => caches.delete(name)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE_PATH)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);

    // Network-first keeps an online visit fresh; offline failures serve the
    // precached copy. Navigation without an exact cache key falls back to the
    // cached standalone index.
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;

      if (request.mode === 'navigate') {
        const fallback = await cache.match(precacheUrl('./index.html'));
        if (fallback) return fallback;
      }

      throw error;
    }
  })());
});
