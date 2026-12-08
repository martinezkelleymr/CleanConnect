// Example 2: the CleanConnect service worker pattern (MDN "Caching" guide).
// App shell: cache first. Navigations: network first, fall back to cache, then /offline.html.
// /api/* and cross-origin requests (Supabase, Stripe): network only, never cached.
const VERSION = 'v1';
const SHELL = ['/', '/index.html', '/app.js', '/offline.html', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => { if (event.data === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  if (event.request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(event.request);
        if (fresh.ok) (await caches.open(VERSION)).put(event.request, fresh.clone());
        return fresh;
      } catch {
        return (await caches.match(event.request)) ?? (await caches.match('/offline.html'));
      }
    })());
    return;
  }
  event.respondWith(caches.match(event.request).then((hit) => hit ?? fetch(event.request)));
});
