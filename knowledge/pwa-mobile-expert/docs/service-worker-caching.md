# Service workers and offline caching

Sources:
- https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers
- https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Caching
- https://developer.mozilla.org/en-US/docs/Web/API/Cache
- https://web.dev/articles/service-worker-lifecycle

- Register from the page: `navigator.serviceWorker.register('/sw.js', { scope: '/' })`. Requires a secure context. The worker controls pages under its scope (by default the folder of `sw.js`, so serve it from the root).
- Lifecycle: `install` (precache the app shell with `event.waitUntil(cache.addAll([...]))`) → `activate` (delete old caches whose name isn't the current version; `clients.claim()` to control open pages) → `fetch`.
- A new worker waits until all tabs of the old one close, unless it calls `self.skipWaiting()`. Safe pattern: show "Update available, Reload", then post a message that triggers `skipWaiting()`, and reload on `controllerchange`.
- Strategies (MDN "Caching" guide):
  - **Cache first** for versioned static assets (hashed JS/CSS, icons, fonts).
  - **Network first, falling back to cache** for HTML navigations so users get fresh pages but still open offline; fall back to an `/offline.html` page.
  - **Stale-while-revalidate** for data that can be a bit old.
  - **Network only** for API calls with user or payment data: **never cache `/api/*`, Supabase auth, or Stripe** responses.
- Only cache `GET` requests with `response.ok`; clone the response before putting it in the cache (`response.clone()`).
- The Cache API is separate from the HTTP cache; set `Cache-Control: no-cache` on `/sw.js` (Netlify header) so updates are found. Browsers check for a new worker at least every 24 h.
- Storage: use `navigator.storage.persist()` to reduce eviction; Safari may evict script-written storage after 7 days without use for sites not added to the Home Screen.
