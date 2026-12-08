---
name: web-performance
description: "Keep CleanConnect fast on mid-range phones: Core Web Vitals budgets, asset strategy, image handling, glass-effect cost, and measuring with Lighthouse CI. Use when building UI or reviewing performance."
---

# Web performance

- Budgets (mobile, mid-range Android over 4G): **LCP < 2.5 s, CLS < 0.1, INP < 200 ms**; JS ≤ 150 KB gzip on the first load; total ≤ 500 KB.
- Ship static HTML with the main content already in it. Hydrate small modules per page. Code-split the console and the pro area.
- Images: AVIF/WebP with `srcset`, explicit `width`/`height`, `loading="lazy"` below the fold. Resize photos before upload.
- Fonts: system font stack first. At most one web font, preloaded, with `font-display: swap`.
- Glass: limit `backdrop-filter` areas; never animate the blur; test scrolling on a real mid-range Android.
- Data: query only the columns you need from Supabase; paginate lists; cache reference data (the price table) in memory.
- Service worker: precache the app shell only; don't precache large images.
- Measure: Lighthouse CI on each change; the web-vitals library reporting to a function (sampled) once live.
