---
name: interaction-design-hig
description: "Design CleanConnect flows and screens following Apple Human Interface Guidelines principles (clarity, deference, depth): navigation, hierarchy, sheets, forms, feedback, and empty and error states. Use when designing or reviewing any user flow."
---

# Interaction design (Apple HIG principles)

## Navigation
- Bottom **tab bar** per role: Customer (Home, Book, Bookings, Account); Host (Properties, Turnovers, Messages, Account); Pro (Today, Jobs, Earnings, Account). The console is separate (desktop-first, signed-in `super_admin` only, no password form since D15).
- Use a **sheet** for focused sub-tasks (add-ons, a date picker, a review). Use push navigation for drill-down. One primary action per screen.

## Key flows (each with a happy path, edge cases and empty, error and offline states)
1. **Quote → book (≤ 60 s):** address/ZIP → home size → service → date and time → price with the fee shown → sign in (OTP) → pay → confirmed (offer a recurring plan, then the install prompt).
2. **Host turnovers:** add property → connect iCal → auto-scheduled turnovers → assign or auto-dispatch → photo checklist review.
3. **Pro job:** today's list → "On my way" → check-in photos → checklist (works offline) → check-out photos → complete → earnings.
4. **Console approve:** choose an agent → chat or start a job → progress → diff review → Approve/Reject, with a clear "this commits to main and deploys" warning and the deploy counter.

## Patterns
- Show progress and status in place; use toasts only for background events. Undo instead of confirm, except for money and destructive actions.
- Forms: one column, labels above, inline validation on blur, autofill, `one-time-code` for OTP.
- Writing style: short, friendly and specific ("Maria arrives 10:00–10:30"), never blame the user.
- Deliverables: flow diagrams (Mermaid) and screen specs in `docs/ux/`, with EN/ES copy and the a11y notes for each screen.
