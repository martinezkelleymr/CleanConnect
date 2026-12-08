---
name: mobile-web
description: "Make CleanConnect feel native on iPhone and Android browsers: viewport, safe areas, touch, keyboard, storage quirks and the Capacitor criteria. Use for any mobile layout or device-specific behavior."
---

# Mobile web (iOS and Android)

- Viewport: `width=device-width, initial-scale=1, viewport-fit=cover`. Pad fixed bars with `env(safe-area-inset-*)`.
- Touch targets ≥ 44×44 px for primary actions (pros may wear gloves); never below 24×24.
- Use `inputmode`, `autocomplete` (`street-address`, `postal-code`, `tel`, `one-time-code`) and the right `type` so the right keyboard appears.
- Avoid `100vh` traps; use `100dvh`. Keep sticky CTAs clear of the keyboard and of the home indicator.
- iOS may clear the storage of websites that aren't installed after a while. Supabase is the source of truth; local data is only a cache.
- Camera: `<input type="file" accept="image/*" capture="environment">` for check-in/out photos.
- Geolocation: only in the foreground, and only after a tap ("I'm on my way").
- Test on real devices every release: a recent iPhone (Safari), a mid-range Android (Chrome), and Samsung Internet.
- **Capacitor criteria** (phase 2): background location, an App Store listing, native push without installing to the Home Screen first, large background photo uploads. Until then, stay a PWA.
