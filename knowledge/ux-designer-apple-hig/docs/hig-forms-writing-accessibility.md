# Apple HIG: entering data, writing, accessibility, plus WCAG 2.2

Sources:
- https://developer.apple.com/design/human-interface-guidelines/entering-data
- https://developer.apple.com/design/human-interface-guidelines/text-fields
- https://developer.apple.com/design/human-interface-guidelines/writing
- https://developer.apple.com/design/human-interface-guidelines/accessibility
- https://www.w3.org/TR/WCAG22/
- https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/

## Entering data (HIG)
- Ask only for what you need; prefill and offer choices (pickers, segmented controls) over free typing; show the right keyboard; validate as early as useful but don't nag while typing; make required fields clear.
- Web mapping: `<label for>`, `autocomplete` (`name`, `email`, `tel`, `street-address`, `postal-code`, `one-time-code`), `inputmode`, `type`, `aria-describedby` for hints and errors, `aria-invalid="true"` on error.

## Writing (HIG)
- Clear, concise, friendly; use the words people use (no jargon); action-oriented button labels ("Book cleaning", not "Submit"); sentence case; consistent terms. CleanConnect writes every string in **EN and ES**.

## Accessibility (HIG + WCAG 2.2 AA)
- Support VoiceOver/TalkBack (meaningful labels, logical order), Dynamic Type/zoom to 200% (WCAG 1.4.4) and reflow at 320 px (1.4.10), contrast 4.5:1 text / 3:1 UI (1.4.3, 1.4.11), Reduce Motion.
- WCAG 2.2 additions to design for:
  - **2.4.11 Focus Not Obscured (Minimum)**: sticky glass bars must not cover the focused element (use `scroll-padding`).
  - **2.5.7 Dragging Movements**: any drag (e.g. reorder) has a single-pointer alternative.
  - **2.5.8 Target Size (Minimum)**: 24×24 CSS px (we use 44×44).
  - **3.2.6 Consistent Help**: help link in the same place on every page.
  - **3.3.7 Redundant Entry**: don't ask for the same info twice in a flow (reuse the service address).
  - **3.3.8 Accessible Authentication (Minimum)**: no cognitive tests; allow paste and password managers; email OTP/magic link is compliant.
