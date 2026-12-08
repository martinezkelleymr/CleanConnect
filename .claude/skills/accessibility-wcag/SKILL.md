---
name: accessibility-wcag
description: "Make CleanConnect meet WCAG 2.2 AA on mobile and desktop: semantics, contrast, focus, target size, accessible authentication, live regions, reduced motion and transparency, VoiceOver and TalkBack. Use when designing, building or testing any UI."
---

# Accessibility (WCAG 2.2 AA)

- Semantics: landmarks; one `h1` per page; buttons are `<button>`; links go somewhere; label every input; group radio buttons in `fieldset` + `legend`.
- Contrast: text ≥ 4.5:1, large text and UI parts ≥ 3:1, including on glass and in dark mode.
- Focus: a visible `:focus-visible` ring; focus never hidden behind sticky bars (2.4.11); a logical order; sheets trap focus and return it on close.
- Targets ≥ 24×24 px (2.5.8), 44×44 for primary actions. A tap alternative for every drag (2.5.7).
- Authentication: OTP or magic link, paste allowed, no puzzles (3.3.8). Don't ask for the same data twice (3.3.7).
- Status: booking updates, form errors and streamed agent replies are announced through `aria-live="polite"` (4.1.3).
- Language: `lang` on `<html>`, plus on mixed-language snippets.
- Motion and transparency: respect `prefers-reduced-motion` and `prefers-reduced-transparency`.
- Media: alt text for job photos (auto-generated, editable).
- Test: axe in every Playwright E2E run (fail on serious or critical issues); VoiceOver on iPhone and TalkBack on Android for each main flow; a keyboard-only pass on desktop.
