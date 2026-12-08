# 05 — Testing and Accessibility

> Research date: 2026-12-08. Sources are at the bottom.

## 1. Test pyramid

| Layer | Tool | What to cover |
|---|---|---|
| Unit | **Vitest** | Pricing (beds/baths/add-ons/fees/rounding to cents), take-rate math, the console **path allow-list** (`..`, `%2e%2e`, absolute paths, backslashes, deny wins over allow, size limits), HMAC cookie sign/verify, rate-limit bucket logic, model-alias mapping |
| Database / RLS | **Supabase CLI** (`supabase start`, `supabase test db`) with **pgTAP** | For each table and role (`anon`, `authenticated` as the owner, `authenticated` as a stranger, the assigned pro): which rows they can select, insert, update and delete. Example: a customer **cannot** set `price_cents` or change `status`; a pro cannot read another pro's jobs; `anon` sees only active pros |
| Functions (integration) | Vitest + `netlify dev`, or by calling handlers directly | `/api/quote` matches the unit pricing; `bookings-create` rejects forged prices and other users' properties; the Stripe webhook signature is checked; the console functions return 401 without a Supabase token or console cookie, 403 for a non-`super_admin` or on a CSRF or origin mismatch, 429 over the limit, and 409 on a stale proposal (codes in [03 §4](03-architecture.md#function-inventory)) |
| External APIs | Mocks (MSW, or `fetch` stubs) | Claude: a streaming reply, `stop_reason: "refusal"`, `max_tokens` with a truncated tool input, API 429/529 errors. GitHub: 409/422 on ref update, a missing workflow permission. Make **no real calls in CI** |
| End-to-end | **Playwright** (`--trace off` by default) | Mobile projects (`devices['iPhone 15']`, `devices['Pixel 7']`) and desktop. Flows: sign up → add property → quote → book → pro accepts → complete with photos → review. Host: connect iCal → turnover auto-scheduled. Console: login → chat → proposal diff → approve (against a test repo or a mocked GitHub) |
| PWA | Playwright + DevTools protocol | The manifest is fetched with the right content type and required fields; the service worker registers and controls the page; `/offline.html` is served with the network off; `/api/*` and `*.supabase.co` are **not** in Cache Storage; update flow works ("update available" → reload) |
| Real devices | Manual, once per release | iPhone (Safari: Add to Home Screen, standalone launch, push permission prompted only after a tap, safe areas); Android (install prompt, WebAPK, push) |
| Performance | **Lighthouse CI** on deploy previews | Budgets: LCP < 2.5 s, CLS < 0.1, INP < 200 ms on a mid-range phone profile. Lighthouse 12+ no longer has a PWA category, so the PWA checks above replace it |
| Security | Static checks + targeted tests | `npm audit`/Dependabot; a secret scan (e.g. gitleaks) in CI; a test that fails if the built `dist/` contains `sb_secret_` (no Supabase secret key may exist at all, D6), `sk-ant-`, `github_pat_` or `ghp_`; headers test (CSP, nosniff, noindex on `/console`) |

Run the suites against every Netlify **deploy preview**. Put E2E and RLS tests in a GitHub Action. Approve commits straight to `main` with no PR step (D2), so CI cannot gate a proposal before it lands: QA runs the affected suites on the proposal before the human approves, and CI on `main` must stay green after it (a red `main` is fixed forward or reverted through the console).

## 2. Accessibility (target: WCAG 2.2 Level AA)

### Automated
- Run **axe-core** via `@axe-core/playwright` on every page and on the main modal/dialog states in E2E. Fail CI on `serious` or `critical` violations.
- Lint JSX/HTML for a11y (e.g. `eslint-plugin-jsx-a11y` if React is used, or `html-validate`).

### WCAG 2.2 items that matter most here [W1][W2]
| Criterion | CleanConnect application |
|---|---|
| 1.4.3 Contrast (Minimum) | Brand teal on white must reach 4.5:1 for text. Check every state (disabled, placeholder, error) |
| 1.4.10 Reflow / 1.4.4 Resize text | Booking flow works at 320 CSS px wide and at 200% text size |
| 2.4.7 Focus visible, **2.4.11 Focus not obscured (new in 2.2)** | Sticky "Book now" bars and cookie banners must not cover the focused element |
| **2.5.8 Target size (minimum, new in 2.2)** | Tap targets at least 24×24 CSS px. Use 44×44 for primary actions (pros wear gloves) |
| **2.5.7 Dragging movements (new in 2.2)** | Calendar/time pickers and photo reordering need a tap alternative to dragging |
| **3.3.7 Redundant entry, 3.3.8 Accessible authentication (new in 2.2)** | Don't ask for the address twice. Magic link/OTP with paste allowed. No cognitive puzzles |
| 3.1.1 / 3.1.2 Language of page / parts | `<html lang="es">` when the UI is in Spanish. Set `lang` on mixed-language snippets |
| 4.1.3 Status messages | Booking confirmations, job-status changes and streamed agent replies are announced through `aria-live="polite"` regions |
| 1.1.1 Non-text content | Checklist photos uploaded by pros get auto-generated alt text ("Kitchen after clean, booking 123"), which the pro can edit |
| 2.3.3 / prefers-reduced-motion | Turn off non-essential animation when the user's system asks for reduced motion |

### Manual
- Screen readers: **VoiceOver on iOS** (the primary mobile audience) and **TalkBack on Android**. Test the full booking flow and the pro job checklist.
- Keyboard-only pass on desktop (the console and the host dashboard).
- Bilingual content review by native Spanish speakers. Plain language (aim for about a grade-8 reading level).
- An accessibility statement page with a contact address for feedback.

## 3. Definition of done (for every feature an agent builds)

1. Unit + RLS + E2E tests added or updated and passing on the deploy preview.
2. axe shows no serious or critical violations. Keyboard and VoiceOver smoke test done.
3. English and Spanish strings present.
4. No new secrets on the client side (the CI secret scan passes).
5. Lighthouse budgets met on mobile.

## Sources

- [W1] W3C — What's new in WCAG 2.2: https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/
- [W2] W3C — WCAG 2.2: https://www.w3.org/TR/WCAG22/
- Deque — axe-core / @axe-core/playwright: https://github.com/dequelabs/axe-core-npm
- Playwright — Emulation (devices): https://playwright.dev/docs/emulation
- Supabase — Testing your database (pgTAP): https://supabase.com/docs/guides/database/testing
- Supabase — Local development: https://supabase.com/docs/guides/local-development
- Lighthouse CI: https://github.com/GoogleChrome/lighthouse-ci
- MDN — Progressive web apps: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps
- Netlify — Deploy previews: https://docs.netlify.com/deploy/deploy-types/deploy-previews/
