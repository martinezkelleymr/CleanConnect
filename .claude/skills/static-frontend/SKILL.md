---
name: static-frontend
description: "Build CleanConnect's static front end: semantic HTML, modern CSS, small JS modules and a light build (e.g. Vite). Use when creating pages, components or front-end build config."
---

# Static front end

- Pages: `index.html` (landing + quote), `book`, `host` (properties, turnovers), `pro` (jobs, checklist), `account`, `console` (Agent Console, noindex).
- Use semantic HTML first: `<header> <nav> <main> <form> <button>`, labels for every input, and landmarks on every page.
- CSS: custom properties from the design tokens (`ui-designer-apple-liquid-glass` owns them), mobile-first layouts, container queries for cards, `@media (prefers-reduced-motion)`, `(prefers-reduced-transparency)` and `(prefers-color-scheme)`.
- JS: small ES modules per page, no global framework required. Add a framework only after an ADR approves it.
- Build: Vite (or similar) outputs to `dist/` with hashed asset names. The build injects `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` only. **No other env values reach the bundle.**
- i18n: every user-facing string comes from `src/i18n/{en,es}.json`. Set `<html lang>` from the user's choice.
- Load `supabase-js` from the bundle, not a CDN (keeps the CSP tight).
- Performance: no render-blocking third-party scripts; lazy-load images; preload the main font.
