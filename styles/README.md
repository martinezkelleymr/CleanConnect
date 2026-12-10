# CleanConnect styles

Link one stylesheet: `<link rel="stylesheet" href="/styles/main.css">` (imports `tokens.css`, `base.css`, `components.css`).
System fonts only; no external requests. Light and dark follow `prefers-color-scheme`. Honors reduced motion, reduced transparency, increased contrast, safe areas.
Glass (`backdrop-filter`) is used only on `.site-header` and `.glass`; everything else is solid.

Plain `h1-h3, p, a, form, label, input, button` are already styled.

## Class names
- Layout: `.site-header` (sticky glass bar; put brand link + `<nav>` + `.lang-toggle` inside), `.site-footer`, `.container` (centered, padded), `.page` (vertical padding; use `.page.container` for a narrow ~38rem column, add `.page--wide` for full width), `.stack` (vertical gap), `.cluster` (wrapping row)
- Cards: `.card` (solid), `.glass` (floating material, small areas only)
- Home: `.hero`, `.hero__title`, `.hero__lead`, `.feature-grid` > `.feature`
- Buttons: `.btn` + `.btn--primary | --secondary | --ghost | --google`; optional `.btn--block`; `aria-busy="true"` = loading; `disabled` / `aria-disabled="true"`. A `.btn` inside a `<form>` is full width.
- Forms: `.field` > `.field__label` + `.input` (+ `.input--code` for 6/10-digit codes) + `.field__hint` + `.field__error` (empty = hidden; set `aria-invalid="true"` on the input, link with `aria-describedby`)
- Password checklist: `ul.password-rules` > `li.rule` (add `.rule--met` when satisfied; a check mark appears, not color alone)
- Feedback: `.alert` + `.alert--info | --error | --success` (add `role="alert"` or `aria-live="polite"`), `.banner` (full-width notice, e.g. "Sign-in is not available yet")
- Other: `.lang-toggle` (buttons/links inside; `aria-pressed="true"` or `aria-current` marks the active one), `.skip-link` (first element in `<body>`, target `#main`), `.visually-hidden`, `.spinner` (add a `.visually-hidden` label next to it)
- TOTP: `.qr` (wrap the SVG), `.secret-key` (the text secret)

## Tokens
`styles/tokens.css`: `--cc-brand`, `--cc-accent`, `--cc-bg`, `--cc-surface`, `--cc-label`, `--cc-label-secondary`, `--cc-separator`, `--cc-success|warning|danger|info`, spacing `--cc-space-*`, radius `--cc-radius-*`, glass `--cc-glass-thin|regular|thick`, motion `--cc-dur-*`, `--cc-ease`.

## Contrast (WCAG 2.2 AA)
Checked with `knowledge/ui-designer-apple-liquid-glass/examples/02-contrast.mjs`. Light: label 15.2:1, secondary 6.7:1, brand on white 6.3:1, white on brand 6.3:1, danger 5.8:1. Dark: label 16.9:1, secondary 8.1:1, brand 10.1:1, dark-on-brand 9.1:1. Control borders >= 3.3:1. Header glass is 88% opaque, so label text stays >= 4.5:1 even over a black backdrop in light mode; use only `--cc-label` text on glass.
