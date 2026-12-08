# Apple HIG: Materials and Liquid Glass

Sources:
- https://developer.apple.com/design/human-interface-guidelines/materials
- https://developer.apple.com/documentation/technologyoverviews/liquid-glass
- https://developer.apple.com/design/human-interface-guidelines/

- **Liquid Glass** is Apple's dynamic material (introduced 2025) that forms a distinct **functional layer for controls and navigation** (tab bars, toolbars, sidebars, sheets) floating above content. It blurs and refracts what's behind it and reacts to light and movement.
- HIG guidance:
  - Use Liquid Glass for the **navigation/control layer**, not for content. Don't make content (lists, cards of data) glass.
  - **Use it sparingly**; avoid glass-on-glass stacks. Let content scroll beneath bars.
  - Two variants: **regular** (adapts, keeps legibility, default) and **clear** (more transparent; only over media-rich content and with a dimming layer for legibility).
  - Tint glass only to convey meaning (e.g. a primary action), not decoration.
- **Standard materials** (ultraThin, thin, regular, thick) provide blur for content layers; use thicker materials where text needs more contrast. Use **vibrant** label colors on materials.
- Accessibility settings change the material: **Reduce Transparency** makes it frostier/opaque; **Increase Contrast** adds borders and higher contrast; **Reduce Motion** reduces the elastic effects. The web equivalents are `prefers-reduced-transparency`, `prefers-contrast: more`, `prefers-reduced-motion`.
- CleanConnect is a web app: we're "Apple-inspired", using CSS `backdrop-filter`; we don't copy Apple's assets or SF Symbols.
