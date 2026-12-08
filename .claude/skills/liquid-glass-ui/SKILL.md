---
name: liquid-glass-ui
description: "Apply an Apple-inspired 'liquid glass' look to CleanConnect: translucent layered materials, depth, light and dark modes, while keeping text legible and performance smooth. Use when styling bars, sheets, cards or overlays."
---

# Liquid-glass UI (Apple-inspired)

- Glass is for **navigation and controls that float above content** (tab bar, nav bar, sheets, floating buttons, toasts). Content cards stay mostly solid for readability.
- Material recipe:
  ```css
  .cc-glass { background: color-mix(in srgb, var(--cc-surface) 62%, transparent);
              backdrop-filter: blur(20px) saturate(1.6); -webkit-backdrop-filter: blur(20px) saturate(1.6);
              border: 1px solid color-mix(in srgb, white 35%, transparent);
              box-shadow: inset 0 1px 0 rgb(255 255 255 / .35), 0 8px 24px rgb(0 0 0 / .12); }
  ```
  Thin, regular and thick variants change opacity (50/62/78%) and blur (12/20/32 px).
- **Legibility comes first:** text on glass uses `--cc-label`, with contrast checked against the worst-case background behind the glass. Raise the opacity when content behind it is busy.
- Fallbacks:
  - `@media (prefers-reduced-transparency: reduce)` → solid surfaces.
  - `@supports not (backdrop-filter: blur(1px))` → solid surfaces.
  - Increased contrast (`prefers-contrast: more`) → solid surfaces with stronger borders.
- Depth: up to 3 layers (content → glass bars → sheet). Never stack glass on glass more than twice.
- Motion: elements react to touch with a small scale (0.97) and a highlight. Turned off under reduced motion.
- Performance: limit blurred areas (they are costly on mid-range Android). Avoid animating `backdrop-filter`. Test scrolling at 60 fps on a mid-range phone.
