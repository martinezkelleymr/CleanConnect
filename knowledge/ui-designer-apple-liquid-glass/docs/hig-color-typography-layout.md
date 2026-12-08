# Apple HIG: Color, Typography, Layout, Dark Mode

Sources:
- https://developer.apple.com/design/human-interface-guidelines/color
- https://developer.apple.com/design/human-interface-guidelines/typography
- https://developer.apple.com/design/human-interface-guidelines/layout
- https://developer.apple.com/design/human-interface-guidelines/dark-mode
- https://www.w3.org/TR/WCAG22/#contrast-minimum

- **Color:** use semantic (role-based) colors that adapt to light/dark and increased contrast, not fixed values. Don't use color as the only way to convey information. Pick a single accent (tint) color for interactive elements. Aim for at least **4.5:1** contrast for text (WCAG AA), **7:1** for small text where possible; Apple recommends checking contrast in both appearances and with Increase Contrast.
- **Dark Mode:** support both appearances; dark backgrounds use elevated (lighter) surfaces for layers above; avoid pure black text on pure white in large areas only if it causes glare; test materials in both.
- **Typography:** iOS default body 17 pt, minimum 11 pt; use Dynamic Type so text scales; use weight and size for hierarchy (Large Title 34, Title 28/22/20, Headline 17 semibold, Body 17, Callout 16, Subheadline 15, Footnote 13, Caption 12/11). On the web: `font-family: system-ui, -apple-system, ...` and `rem` sizes so user font settings apply.
- **Layout:** respect **safe areas**; keep controls out of the home-indicator area; consistent margins (16 pt on iPhone, 20 on larger); align to a grid; prioritise content at the top; support portrait and landscape.
- **Hit targets:** at least **44×44 pt** (WCAG 2.2 2.5.8 minimum is 24×24 CSS px; use 44).
