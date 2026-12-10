// CleanConnect service worker. Owner: Piper (pwa-mobile-expert).
// Plain JS, no imports: it is copied to dist/sw.js as-is and served at /sw.js (scope "/").
//
// What it does:
//  - Precaches the app shell (home page, /offline/, their hashed CSS/JS, icons, manifest).
//  - Serves /offline/ when a page navigation fails because the network is down.
//  - Caches hashed /assets/* and /icons/* cache-first (the names change when the content changes).
//
// What it never does (network only, never stored):
//  - /api/*, /.netlify/*, anything cross-origin (Supabase, Stripe, Turnstile ...), non-GET requests.
//  - HTML or data of /auth/*, /account/*, /console/*, /book/*, /bookings/*, /pro/* (tokens, personal data).
//  - The only HTML kept in the cache is "/" (static, no personal data) and "/offline/".
//
// Updates: a new worker WAITS. It calls skipWaiting() only when the page posts 'SKIP_WAITING'
// (the person tapped "Reload"), so code is never swapped in the middle of a form.

// Nell: replace this token in dist/sw.js at build time with the commit or deploy id (see hand-off).
// Without it the cache name is stable and old hashed assets are trimmed by the size cap below.
const BUILD_ID = '__BUILD_ID__';
const PREFIX = 'cc-';
const SHELL_CACHE = `${PREFIX}shell-${BUILD_ID}`;
const ASSET_CACHE = `${PREFIX}assets-${BUILD_ID}`;
const OFFLINE_URL = '/offline/';
const HOME_URL = '/';
const MAX_ASSET_ENTRIES = 80;

const PRECACHE_OPTIONAL = [
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/icon.svg',
];

// Paths that are never answered from, or written to, a cache. A match means "let the network handle it".
const NETWORK_ONLY_PREFIXES = ['/api/', '/.netlify/', '/auth/', '/account/', '/console/', '/book/', '/bookings/', '/pro/'];

function pathMatches(pathname, prefix) {
  // '/auth/' matches '/auth/login/' and also '/auth' (no trailing slash).
  return pathname.startsWith(prefix) || pathname === prefix.slice(0, -1);
}

function isNetworkOnlyPath(pathname) {
  return NETWORK_ONLY_PREFIXES.some((p) => pathMatches(pathname, p));
}

function isCacheableAsset(pathname) {
  return pathname.startsWith('/assets/') || pathname.startsWith('/icons/') || pathname === '/manifest.webmanifest';
}

// A response is safe to store only if it is a plain, successful, non-redirected same-origin GET answer
// and the server did not forbid storing it.
function isStorable(response) {
  if (!response || !response.ok || response.status !== 200 || response.type !== 'basic' || response.redirected) return false;
  if (response.headers.has('Set-Cookie')) return false;
  const cc = (response.headers.get('Cache-Control') || '').toLowerCase();
  return !cc.includes('no-store') && !cc.includes('private');
}

// The hashed files a page needs, read from its own HTML (no build-time list to keep in sync).
function assetUrlsFromHtml(html) {
  const urls = new Set();
  for (const m of html.matchAll(/(?:src|href)="(\/(?:assets|icons)\/[^"?#]+)"/g)) urls.add(m[1]);
  return urls;
}

async function precachePage(cache, url, { required }) {
  const response = await fetch(new Request(url, { cache: 'reload' }));
  if (!isStorable(response)) {
    if (required) throw new Error(`precache failed: ${url}`);
    return;
  }
  const html = await response.clone().text();
  await cache.put(url, response);
  const assets = [...assetUrlsFromHtml(html)];
  const results = await Promise.allSettled(assets.map((a) => fetchAndStore(cache, a)));
  if (required && results.some((r) => r.status === 'rejected')) throw new Error(`precache assets failed: ${url}`);
}

async function fetchAndStore(cache, url) {
  const response = await fetch(new Request(url, { cache: 'reload' }));
  if (!isStorable(response)) throw new Error(`not storable: ${url}`);
  await cache.put(url, response);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // The offline page and its assets are required: without them there is nothing to show offline.
    await precachePage(cache, OFFLINE_URL, { required: true });
    // The rest of the shell is best effort, so a flaky icon never blocks an update.
    await Promise.allSettled([
      precachePage(cache, HOME_URL, { required: false }),
      ...PRECACHE_OPTIONAL.map((u) => fetchAndStore(cache, u)),
    ]);
    // No skipWaiting() here on purpose: see the 'message' handler.
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, ASSET_CACHE]);
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && !keep.has(key)) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

async function offlineResponse() {
  return (await caches.match(OFFLINE_URL, { cacheName: SHELL_CACHE, ignoreVary: true })) ||
    new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

async function handleNavigation(request, url) {
  const isHome = url.pathname === HOME_URL;
  try {
    const response = await fetch(request);
    // Keep a fresh copy of the static home page only. Every other page is never stored.
    if (isHome && !url.search && !request.headers.has('authorization') && isStorable(response)) {
      const copy = response.clone();
      (await caches.open(SHELL_CACHE)).put(HOME_URL, copy).catch(() => undefined);
    }
    return response;
  } catch {
    if (isHome) {
      const home = await caches.match(HOME_URL, { cacheName: SHELL_CACHE, ignoreVary: true });
      if (home) return home;
    }
    return offlineResponse();
  }
}

async function trimAssets(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ASSET_ENTRIES; i++) await cache.delete(keys[i]);
}

async function handleAsset(request) {
  // Precached files live in the shell cache, runtime ones in the asset cache. ignoreVary: module scripts send an
  // Origin header that a stored response (fetched without one) would otherwise not match when the server says Vary: Origin.
  const hit = await caches.match(request, { ignoreVary: true });
  if (hit) return hit;
  const response = await fetch(request);
  if (isStorable(response)) {
    const cache = await caches.open(ASSET_CACHE);
    await cache.put(request, response.clone());
    trimAssets(cache).catch(() => undefined);
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Cross-origin (Supabase, Stripe, ...) and private paths: do not touch, the browser goes to the network.
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    if (isNetworkOnlyPath(url.pathname)) {
      // Network only, but still show the offline page if the network is down. Never stored.
      event.respondWith(fetch(request).catch(() => offlineResponse()));
      return;
    }
    event.respondWith(handleNavigation(request, url));
    return;
  }

  if (isNetworkOnlyPath(url.pathname)) return;
  if (isCacheableAsset(url.pathname)) event.respondWith(handleAsset(request));
  // Anything else (sw.js itself, robots.txt ...) goes straight to the network.
});
