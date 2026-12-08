# CSS for glass: backdrop-filter and user-preference media queries

Sources:
- https://developer.mozilla.org/en-US/docs/Web/CSS/backdrop-filter
- https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-transparency
- https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-contrast
- https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion
- https://developer.mozilla.org/en-US/docs/Web/CSS/@supports

- `backdrop-filter: blur(20px) saturate(180%)` applies effects to the area **behind** the element; the element's background must be partly transparent to see it. Baseline widely available (Safari supports unprefixed since 18; keep `-webkit-backdrop-filter` for older iOS).
- Wrap in `@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))` and give a solid fallback background.
- Blur is GPU-expensive: limit to a few fixed elements (bars, sheets), avoid on long scrolling lists and on elements that animate size.
- `@media (prefers-reduced-transparency: reduce)` (Chromium; Safari/Firefox not yet): switch glass to an opaque surface. `@media (prefers-contrast: more)`: add a 1px solid border and stronger text. `@media (prefers-reduced-motion: reduce)`: remove springy transitions.
- Contrast must be measured against the **worst-case backdrop** (e.g. white photo behind a light bar); add a tint layer so text keeps 4.5:1.
