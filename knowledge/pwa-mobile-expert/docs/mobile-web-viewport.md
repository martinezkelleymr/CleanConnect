# Mobile web: viewport, safe areas and display mode

Sources:
- https://developer.mozilla.org/en-US/docs/Web/HTML/Viewport_meta_tag
- https://developer.mozilla.org/en-US/docs/Web/CSS/env
- https://developer.mozilla.org/en-US/docs/Web/CSS/@media/display-mode
- https://developer.mozilla.org/en-US/docs/Web/CSS/length#dynamic_viewport_units

- `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`. Never set `user-scalable=no` or `maximum-scale=1` (it blocks zoom: WCAG 1.4.4).
- With `viewport-fit=cover`, pad fixed bars with `env(safe-area-inset-top|bottom|left|right)`, e.g. `padding-bottom: calc(12px + env(safe-area-inset-bottom))` for a bottom tab bar.
- Use `100dvh` (dynamic viewport) instead of `100vh` for full-height screens on mobile browsers whose toolbars expand and collapse.
- `@media (display-mode: standalone)` styles the installed app (hide "Install" UI, add your own back button if needed).
- Inputs: font-size ≥ 16px prevents iOS zoom on focus; use `inputmode`, `autocomplete` (`email`, `tel`, `one-time-code`, `postal-code`) and `enterkeyhint`.
- `<meta name="theme-color" content="#..." media="(prefers-color-scheme: light)">` colors the browser UI.
