// Cache first, so the app reopens offline. Bump VERSION after changing any file.
importScripts('assets.js');
const VERSION = 'mct-v5';
const SHELL = ['./', 'index.html', 'styles.css', 'assets.js', 'tracker.js', 'db.js', 'app.js', 'icon.svg', 'how.html', 'evaluation/failure-1-camera1-42s.png', 'evaluation/failure-2-camera3-42s.png'];
const CORS_ASSETS = [ASSETS.bundle, `${ASSETS.wasm}/vision_wasm_internal.js`, `${ASSETS.wasm}/vision_wasm_internal.wasm`, ASSETS.model];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await cache.addAll([...SHELL.map((url) => new Request(url, { cache: 'reload' })), ...CORS_ASSETS]);
    // docs.opencv.org sends no CORS headers: opaque response, usable by <script>.
    await cache.put(ASSETS.opencv, await fetch(ASSETS.opencv, { mode: 'no-cors' }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('mct-') && key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const local = url.origin === location.origin && !/\/(data|demo)\//.test(url.pathname); // the page caches the demo itself
  if (!local && request.url !== ASSETS.opencv && !CORS_ASSETS.includes(request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(request, { ignoreSearch: request.mode === 'navigate', ignoreVary: true });
    if (hit) return hit;
    const response = await fetch(request);
    if (response.ok || (response.type === 'opaque' && request.url === ASSETS.opencv)) {
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
