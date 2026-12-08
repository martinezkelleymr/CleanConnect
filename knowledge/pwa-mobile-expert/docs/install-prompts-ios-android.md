# Install prompts on Android and iOS

Sources:
- https://web.dev/articles/customize-install
- https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeinstallprompt_event
- https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable
- https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/

## Android / Chromium
- When the criteria are met, the browser fires `beforeinstallprompt`. Call `event.preventDefault()`, keep the event, and show your own Install button at a sensible moment (e.g. after a first booking), not on first load.
- On click: `deferred.prompt()`, then `const { outcome } = await deferred.userChoice` (`'accepted' | 'dismissed'`). The event can be used **only once**.
- Listen for `appinstalled` to hide the button and record the install. Detect an installed launch with `matchMedia('(display-mode: standalone)').matches`.
- `beforeinstallprompt` is non-standard and **not supported in Safari or Firefox**.

## iOS / iPadOS (Safari)
- There is no install prompt API. The user taps **Share → Add to Home Screen** in Safari (iOS 16.4+ also lets other browsers add web apps to the Home Screen).
- Show a small, dismissible instruction sheet in Safari when not standalone (`navigator.standalone !== true`) with the Share icon, in EN/ES.
- **Web Push on iOS 16.4+ works only for web apps added to the Home Screen.** Permission must be requested from a **user gesture** (e.g. a "Turn on booking alerts" button), using the standard Push API + Notifications API with VAPID; no Apple developer account needed.
- Home Screen web apps have their own storage, separate from Safari; signing in again after install is expected.
- Badging: `navigator.setAppBadge(n)` works for Home Screen web apps with notification permission.
