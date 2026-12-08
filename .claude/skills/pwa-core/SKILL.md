---
name: pwa-core
description: "Make CleanConnect an installable, offline-capable PWA on iPhone and Android: manifest, service worker caching, install prompts, update flow and Web Push. Use for any manifest, service-worker, install or notification work."
---

# PWA core

## Manifest (`/manifest.webmanifest`, served as `application/manifest+json`)
`id`, `name`, `short_name`, `start_url: "/?source=pwa"`, `scope: "/"`, `display: "standalone"`, `theme_color`, `background_color`, icons **192 and 512** (plus a maskable 512), `screenshots` (narrow + wide), `shortcuts`. Plus `<link rel="apple-touch-icon">` (180 px) for iOS.

## Install
- Android/Chromium: capture `beforeinstallprompt`, show our own "Install" button after a moment of value (e.g. a booking confirmed), call `prompt()`, and track `appinstalled`.
- iOS: there is no prompt event. Detect iOS when not standalone and show the bilingual coach mark "Share → Add to Home Screen".

## Service worker caching
| Request | Strategy |
|---|---|
| HTML | Network-first → cached `/offline.html` |
| Hashed assets | Cache-first, versioned by build ID |
| `*.supabase.co`, `/api/*` | **Never cached** |

- Updates: when a new service worker is waiting, show "Update available → Reload", then call `skipWaiting`. Never swap code in the middle of a booking.
- Offline: the pro's checklist lives in IndexedDB and syncs when the app is back online. iOS has no Background Sync, so replay on open/focus.

## Web Push
- iOS 16.4+ only for Home Screen apps. Ask for permission **only after a user tap** ("Turn on job alerts").
- Store push subscriptions in Supabase (RLS: owner only). Functions send pushes with VAPID keys (secret in env vars).

Reference: `docs/02-pwa-installability.md`.
