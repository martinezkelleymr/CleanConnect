# Worked example: flow spec, "Book a standard cleaning" (customer, iPhone)

Owner: Wren (ux-designer-apple-hig). Visual: Sable. Build: pwa-mobile-expert. Strings in EN/ES.

## Goal and success
A signed-out visitor books a standard cleaning in **under 2 minutes** with **≤ 3 screens before payment**. Metric: booking conversion from "Get a price".

## Flow
1. **Home** (tab: Home) → primary button "Get a price" / "Ver precio". No sign-in needed yet (HIG onboarding: defer sign-in).
2. **Sheet: Your home** (large detent). Fields: ZIP (`inputmode="numeric"`, `autocomplete="postal-code"`), bedrooms and bathrooms (steppers, 44×44 targets), service type (segmented: Standard / Deep / Move-out). Live price shown in cents-accurate USD ("$175.00"). Button "Choose a time".
3. **Sheet: Time**: next 14 days as chips; unavailable slots disabled with a text reason (not color only).
4. **Sign in** (only now): email → 6-digit code (`autocomplete="one-time-code"`, paste allowed: WCAG 3.3.8). Address entered once and reused (3.3.7).
5. **Review & pay**: summary, cancellation policy in plain words, "Book cleaning" / "Reservar limpieza". Card held, charged after the job.
6. **Confirmation**: inline success, "Add to calendar", ask for notification permission **here** with the benefit ("Get a text when your pro is on the way").

## States
- Empty: no pros for ZIP → "We're not in 33XXX yet. Get notified" (EN/ES).
- Error: payment declined → message next to the card field, focus moves to it, nothing else lost.
- Loading: skeleton price, button disabled with `aria-busy`.
- Offline: banner "You're offline. Your details are saved."; booking button disabled.

## Accessibility acceptance
- Every step operable with VoiceOver and keyboard; focus moves to the sheet title on open and returns to the trigger on close; Escape/Cancel closes; sticky bar never hides focus (2.4.11); axe: 0 violations (see 02-accessible-form).
