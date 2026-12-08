# Web app manifest and installability

Sources:
- https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable
- https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest
- https://web.dev/articles/install-criteria

- Link it from every page: `<link rel="manifest" href="/manifest.webmanifest">` (served as `application/manifest+json`).
- Chromium browsers (Chrome, Edge, Samsung Internet) require, to offer install:
  - `name` or `short_name`;
  - `icons` including a **192px and a 512px** icon;
  - `start_url`;
  - `display` set to `fullscreen`, `standalone`, `minimal-ui` or `window-controls-overlay`;
  - `prefer_related_applications` absent or `false`;
  - the page served over **HTTPS** (or localhost);
  - user engagement heuristics: the user clicked/tapped once and spent at least 30 s on the page at some point.
- A service worker with a fetch handler is no longer required by Chrome for install, but it is needed for offline support.
- Useful members: `id` (stable app identity, e.g. `"/"`), `scope`, `theme_color`, `background_color` (splash screen), `description`, `screenshots` (richer install UI on Android/desktop: `form_factor: "narrow"|"wide"`), `shortcuts`, `lang`, `dir`.
- Icons: provide `"purpose": "maskable"` icons with a safe zone (the inner 80% circle) so Android can crop them; keep a separate `"any"` icon.
- Safari/iOS reads the manifest for `name`, `display`, `start_url` and icons since iOS 16.4, but still honors `<link rel="apple-touch-icon">` (180x180), which you should keep.
