# 02 — PWA Installability on iPhone and Android (and When to Use Capacitor)

> Research date: 2026-12-08. Sources are at the bottom.

## 1. What every platform needs

1. **HTTPS.** Netlify provides it automatically, including on deploy previews.
2. **A web app manifest** linked from every page: `<link rel="manifest" href="/manifest.webmanifest">` [M1][M2].
3. **A service worker** for offline support, caching and Web Push. iOS needs it for push. Chromium uses the manifest for installability [M2]. Ship a service worker anyway: CleanConnect needs offline job checklists and push notifications.

### Recommended `manifest.webmanifest`

```json
{
  "id": "/",
  "name": "CleanConnect — South Florida Cleaning",
  "short_name": "CleanConnect",
  "description": "Book vetted cleaners in Miami-Dade, Broward and Palm Beach.",
  "lang": "en",
  "start_url": "/?source=pwa",
  "scope": "/",
  "display": "standalone",
  "orientation": "portrait",
  "theme_color": "#0E7C86",
  "background_color": "#FFFFFF",
  "icons": [
    { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/icons/maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ],
  "screenshots": [
    { "src": "/screens/book-narrow.png", "sizes": "1080x1920", "type": "image/png", "form_factor": "narrow" },
    { "src": "/screens/dashboard-wide.png", "sizes": "1920x1080", "type": "image/png", "form_factor": "wide" }
  ],
  "shortcuts": [
    { "name": "Book a clean", "url": "/book" },
    { "name": "My jobs (pros)", "url": "/pro/jobs" }
  ]
}
```

Serve it with `Content-Type: application/manifest+json`. The Netlify `_headers` file or `netlify.toml` can set this.

## 2. Android (Chrome, Edge, Samsung Internet)

- Chromium browsers require these manifest members: `name` or `short_name`, **192 px and 512 px icons**, `start_url`, and `display` and/or `display_override` [M2]. The site must be served over HTTPS.
- When the criteria are met, the browser fires **`beforeinstallprompt`**. Capture it and show your own "Install app" button at a good moment, such as after a first booking is confirmed [M4]:

```js
let deferredPrompt;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  showInstallButton();
});
installButton.addEventListener('click', async () => {
  deferredPrompt.prompt();
  const { outcome } = await deferredPrompt.userChoice;
  deferredPrompt = null;
});
window.addEventListener('appinstalled', () => track('pwa_installed'));
```

- Adding `description` and `screenshots` upgrades Chrome's small install bar to a richer, store-like dialog [M4].
- Firefox on Android does not fire `beforeinstallprompt`. Users install from the browser menu instead [M3].
- An installed PWA on Android becomes a WebAPK. It appears in the app drawer and supports Web Push, badging and share target.

## 3. iPhone and iPad (Safari, plus other browsers on iOS 16.4+)

- **There is no install prompt and no `beforeinstallprompt` event** [M3][M4]. Users install with **Share → Add to Home Screen**. Since iOS/iPadOS 16.4, third-party browsers can also add to the Home Screen [M5].
- If the manifest sets `display: standalone` (or `fullscreen`), the icon opens as a standalone web app. Without a manifest, it is only a bookmark [M5].
- **Web Push** works only for web apps that were **added to the Home Screen** (iOS 16.4+). Permission must be requested **in response to a user tap**, such as a "Turn on job alerts" button [M5]. It uses Apple Push Notification service (APNs). No Apple Developer account is needed [M5].
- The manifest `id` member and the Badging API are supported from iOS 16.4 [M5].
- Practical iOS checklist:
  - Add `<link rel="apple-touch-icon" href="/icons/apple-touch-icon-180.png">`. iOS uses this for the Home Screen icon.
  - Add `<meta name="theme-color">`, and handle the safe areas with `viewport-fit=cover` plus `env(safe-area-inset-*)`.
  - Detect iOS when the app is **not** standalone (`!matchMedia('(display-mode: standalone)').matches && !navigator.standalone`). Show a short, bilingual **"Tap Share, then Add to Home Screen"** coach mark, and once installed, prompt for push.
  - Expect the storage of a website that is not installed to be cleared after a period without use. Keep the source of truth in Supabase, not in local storage.
  - Background Sync and Periodic Background Sync are not available on iOS. Queue offline actions and replay them when the app is opened again.

## 4. Service worker strategy for CleanConnect

| Request | Strategy |
|---|---|
| App shell (HTML) | Network-first, with a cached `/offline.html` fallback |
| Hashed static assets (JS/CSS/fonts/icons) | Cache-first, versioned by build hash |
| Supabase REST/Auth/Realtime (`*.supabase.co`) | **Never cached** by the service worker (it holds auth tokens and personal data) |
| Netlify Functions (`/api/*`) | Network only |
| Pro's today's-jobs checklist | Stored in IndexedDB by the app, so a pro can tick boxes in a building with bad signal. Sync when back online |

Use `skipWaiting` only after the user taps "Update available, reload", so a deploy never swaps code mid-booking. Bump the cache version on every deploy (inject the build ID at build time).

## 5. When to add a native wrapper (Capacitor)

Stay a **PWA first**. Add **Capacitor** (it wraps the same web code into iOS and Android apps) when one of these becomes a real requirement:

| Need | PWA today | Capacitor |
|---|---|---|
| Listing in the App Store / Play Store (discovery, trust for older customers) | No (Android can use a Trusted Web Activity) | Yes |
| **Background geolocation** (pro "on my way" tracking with the screen locked) | Foreground only | Yes, with plugins |
| Reliable push on iOS **without** asking users to add to Home Screen first | No | Yes (native push) |
| Native camera and photo-library control for large check-in/out photo sets, background uploads | Partial (`<input capture>`) | Yes |
| Long-lived offline storage that iOS won't clear | Limited | Yes |
| Biometric login, NFC lockbox / smart-lock integrations | Limited | Yes |
| In-app purchase rules | N/A (Stripe on the web works) | Apple/Google rules apply to *digital* goods only. Cleaning is a physical service, so Stripe is still allowed |

**Recommendation:** launch as a PWA. Because the codebase is a static site, `npx cap add ios android` can wrap it later. Plan for this in phase 2, when pro-side background location and App Store presence matter.

## Sources

- [M1] MDN — Web application manifest: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest
- [M2] MDN — Making PWAs installable: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable
- [M3] What PWA Can Do Today — Installation: https://whatpwacando.today/installation/
- [M4] web.dev — Installation prompt: https://web.dev/learn/pwa/installation-prompt
- [M5] WebKit — Web Push for Web Apps on iOS and iPadOS (16.4): https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- MDN — Service Worker API: https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API
- Capacitor docs: https://capacitorjs.com/docs
