---
name: design-system
description: "Define and maintain CleanConnect's visual design system: tokens (color, type, spacing, radius, elevation, blur, motion) as CSS custom properties and a small component library. Use when creating or changing any visual style or component."
---

# Design system

- Tokens live in `styles/tokens.css` as CSS custom properties, with light and dark values:
  - Color: `--cc-brand` (teal), `--cc-accent`, `--cc-bg`, `--cc-surface`, `--cc-label`, `--cc-label-secondary`, `--cc-separator`, `--cc-success|warning|danger`.
  - Type: the system font stack `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif`. Scale: 34/28/22/20/17(body)/15/13/12, using rem.
  - Spacing: a 4-px base (4, 8, 12, 16, 20, 24, 32, 44). Radius: 10, 14, 20, 28 (pill = 999).
  - Elevation and materials: `--cc-glass-thin|regular|thick` (see liquid-glass-ui).
  - Motion: 150/250/400 ms with spring-like `cubic-bezier(.2,.8,.2,1)`. Turned off under `prefers-reduced-motion`.
- Components: Button (primary/secondary/plain/destructive), Card, List row, Sheet (bottom), Tab bar, Nav bar, Segmented control, Text field, Stepper, Date/time picker, Badge, Toast, Empty state, Skeleton.
- Every component documents its states (default, hover, pressed, focus-visible, disabled, loading, error), dark mode, and ES text length (Spanish runs ~20–30% longer).
- Contrast: text ≥ 4.5:1, large text and UI parts ≥ 3:1, checked on every background, glass included.
- Our own brand and icons. **Apple-inspired, not Apple's assets** (no SF Symbols files or Apple trademarks).
