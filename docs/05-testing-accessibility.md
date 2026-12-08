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

Run E2E, RLS and function suites in GitHub Actions against a local build or `netlify dev` (Netlify Free: do not spend deploy previews on tests; Lighthouse CI and the real-device checks may use a preview). Put E2E and RLS tests in a GitHub Action. Approve commits straight to `main` with no PR step (D2), so CI cannot gate a proposal before it lands: QA runs the affected suites on the proposal before the human approves, and CI on `main` must stay green after it (a red `main` is fixed forward or reverted through the console).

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

## 3. Auth test plan (D6, D7, D8)

> Plan only; no test code exists yet. Owner: Tessa. Inputs: [03 §2 and §5](03-architecture.md), [04 §3](04-agent-console.md), [06](06-security.md), [07 build plan](07-build-plan.md), [specs/auth-requirements.md](specs/auth-requirements.md) (S1–S8), [specs/auth-flow.md §11](specs/auth-flow.md). Tested shapes to copy: `knowledge/supabase-auth-engineer/examples/` (`01-profiles-auth.*`, `02-function-guard.*`).
> **No real Claude, GitHub, Stripe or Supabase calls in CI.** RLS tests run on a local `supabase start` stack seeded as the database owner (never `service_role`); function tests inject a fake Supabase client or a stub `fetch`; E2E mocks Supabase Auth and Turnstile at the network layer.

### 3.1 pgTAP: `profiles`, auth RLS and RPC hygiene (`supabase/tests/`, run by `supabase test db`)

Run each case as the named role with `set local role` plus `set local request.jwt.claims`. Assert a blocked `UPDATE` by row count (RLS returns `200 []`) and a missing grant by `42501`.

| # | Case | Expected |
|---|---|---|
| P1 | `authenticated` selects `profiles` | sees exactly their own row; user B's row gives 0 rows |
| P2 | `update profiles set display_name/locale` on own row (the editable columns in the final schema) | succeeds |
| P3 | `update profiles set role = 'super_admin'` on own row | `42501` |
| P4 | `update profiles set role = <current value>` (setting it to the same value) | `42501` (the column has no grant, so equal values are still refused) |
| P5 | `update profiles set role = ...` for another user's row | `42501` (grant is checked before RLS); an allowed column on another user's row touches 0 rows |
| P6 | `insert into profiles` and `delete from profiles` as `authenticated` | `42501` both |
| P7 | `anon` selects, updates, inserts, deletes | `42501` each (no grant at all) |
| P8 | Sign-up fixture with `raw_user_meta_data = {"role":"super_admin"}` (and `{"role":"host"}`) | profile exists, `role = 'user'` |
| P9 | The trigger when metadata is empty, `null`, or has a 10,000-character `full_name`/`locale: 'fr'` | profile still created (a failing trigger blocks every sign-up); name truncated, locale falls back to `en` |
| P10 | Call `private.handle_new_user()` directly as `anon` and `authenticated`; and `select` from the `private` schema | `42501`; the schema is not in the API's exposed schemas |
| P11 | Role guard trigger and audit (06 §3): the lead's SQL-editor `update ... set role` as the database owner | succeeds and writes one `private.role_changes` row (old, new, `session_user`); the same statement as `authenticated` never reaches the trigger |
| P12 | Delete the `auth.users` row | the profile cascades away |
| P13 | **Catch-all over `pg_proc`**: list every `prosecdef` function outside `pg_catalog`/`information_schema`/Supabase-owned schemas | each has `proconfig` containing `search_path=` (empty); `has_function_privilege('anon', oid, 'execute')` is false unless the name is on a short, reviewed exception list (today: none; `keepalive` is `security invoker`); `has_function_privilege('public', ...)` is false; `private.handle_new_user` is not executable by `anon`/`authenticated`. A new function with no entry fails the test |
| P14 | Same catch-all for tables: every table in `public` has `relrowsecurity = true` | none without RLS |
| P15 | `bookings`: `has_table_privilege('authenticated', 'public.bookings', 'insert'/'update'/'delete')` and column privilege on `price_cents`, `status` | all false; a direct `insert` and `update bookings set price_cents` give `42501`; `anon` cannot select |
| P16 | `create_booking` pricing | the stored `price_cents` equals `quote_price(...)` for the same inputs and `service_prices` rows; changing a `service_prices` row changes the next booking; a caller-supplied price argument does not exist or is ignored; another user's property is refused; inactive service refused; `anon` cannot execute (`42501`); a `pro` calling it as customer follows the role rule in the spec |
| P17 | `accept_job`, `start_job`: wrong role, stranger, wrong status | refused; an RPC that touches 0 rows raises, never returns success |
| P18 | `service_prices`: `anon` and `authenticated` read active rows only; no write grant | `42501` on write |

Run time target: under 60 s on `supabase start`. Until `supabase test db` runs in CI, the plain-SQL harness in `knowledge/supabase-auth-engineer/examples/run.sh` is the reference (it is "pgTAP-style", not real pgTAP).

### 3.2 Vitest: the function guard (D6), `netlify/functions/_lib/guard.ts`

Import the handler or guard directly; inject a fake `createClient` that records every call and answers per token. Matrix (03 §5.2, 06 §11.2):

| # | Case | Expected |
|---|---|---|
| G1 | No `Authorization`, empty, `Basic x`, `Bearer` with no token, token in a cookie or query string | 401 `no_token`; Supabase never called |
| G2 | Malformed JWT (not three parts) | 401 `invalid_token`, no Supabase call |
| G3 | Expired token (`getClaims` and `getUser`) | 401 `invalid_token` |
| G4 | Tampered token (Auth answers `403 bad_jwt`) and a wrong `aud` or `iss` | 401 |
| G5 | **Revoked session through `getUser`:** token still within `exp` but the session was deleted (`session_not_found`), user deleted, user banned | 401 on every `super_admin` route; the same token passes `getClaims` on an ordinary route (this proves the two paths differ, as documented) |
| G6 | Valid token, profile role `user`/`pro`/`host` on a `super_admin` route; no profile row | 403 `forbidden` |
| G7 | Valid `super_admin` | handler runs with the verified id and role |
| G8 | Auth server unreachable, timeout, 5xx | 503 `auth_unavailable`; never 200, never 403 (fail closed) |
| G9 | Role read fresh: request 1 as `super_admin`, demote in the fake DB, request 2 with the same token | 403 on request 2 |
| G10 | **Two users in a row in one process** (warm instance): A (`super_admin`) then B (`user`), then B then A | each sees only their own role; no module-level client, user or role cache (test also greps the module for top-level `let`/`const` clients) |
| G11 | Metadata claims `role: super_admin` in `user_metadata` or in a JWT claim | ignored; DB role wins |
| G12 | Every Supabase call carries the publishable key plus the caller's own Bearer, never another key | assert on recorded headers |
| G13 | Startup refusal (D6): env has `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, or a key starting `sb_secret_` / a legacy `service_role` JWT as the publishable key | the config reader throws before any request |
| G14 | **Order** (06 §11.2): spy on each stage. Kill switch off → 503 with auth, role, limiter and validation never called. Bad token with a bad body and an exhausted limit → 401 (no validation error leaked). Wrong role with an exhausted limit → 403 and the limiter is not charged. Valid caller over the limit with a bad body → 429, not 400. Valid caller, bad body → 400 | the order is kill switch → auth → role → rate limit → validation |
| G15 | Console routes only: valid `super_admin` token but no `__Host-cc_console` cookie → 401 `console_session_required`; cookie `sub` differs from the token's user → 401; idle over 30 min or over 8 h → 401; POST without `X-Console-CSRF`, with a foreign `Origin` or `Sec-Fetch-Site: cross-site` → 403 `csrf_failed` | per 04 §3.2 |
| G16 | A write blocked by RLS (`200 []`) | mapped to 404/403, never success |
| G17 | Exceptions list (06 §11.3): the Stripe webhook and scheduled functions are the only handlers allowed to skip the guard. A test enumerates `netlify/functions/*.ts` and fails if a handler neither calls the guard nor is on the named list | catches a forgotten guard |
| G18 | Errors and logs: no response body or log line contains the token, the `Authorization` header or a stack trace | assert on captured output |

### 3.3 Playwright with mocked Supabase Auth (`tests/e2e/auth/`)

Projects: `iPhone 15`, `Pixel 7`, desktop Chrome; each run in **EN and ES** (`lang` switch and `<html lang>` asserted). `@axe-core/playwright` on every screen and state below (fail on serious or critical), plus a keyboard-only pass. Mock `**/auth/v1/**` and the Turnstile script with `page.route`; no real mailbox. Run against a local build or `netlify dev`, not a paid preview.

| # | Flow (story) | Checks |
|---|---|---|
| E1 | Sign up (S1) | neutral "check your email" for a new and an existing address (same text, same screen); weak password errors; Turnstile token sent; the draft booking survives |
| E2 | Confirm | callback exchanges the code once, `replaceState` removes `?code`, lands signed in with role `user`; expired/used link shows the retry screen; no redirect loop |
| E3 | Log in (S2) | success; **wrong password and unknown email show the identical generic message**, password cleared, email kept, focus on the password; `WeakPasswordError` and 429 map to EN/ES text |
| E4 | Unconfirmed (S6) | `email_not_confirmed` with the right password shows the resend screen (60 s cooldown, one polite announcement at start and end); with a wrong password shows the generic message |
| E5 | Forgot and reset (S4) | same text for existing, missing and Google-only email; `/auth/reset` with no recovery session shows the expired screen; success calls `updateUser` then `signOut({scope:'others'})`; the old password fails afterwards |
| E6 | 6-digit code path | paste works, `autocomplete="one-time-code"`, wrong code keeps the field with a message, resend |
| E7 | Google (S5) | button calls `signInWithOAuth({provider:'google'})` with the exact `redirectTo`; mocked return to `/auth/callback?code=` signs in; cancel (`error=access_denied`) returns to the form with the cancel message; slow state after 8 s; same email through password and Google gives one profile |
| E8 | Log out (S3) | **Log out calls `scope:'local'`** (other-device session in the mock stays valid); **Log out of all devices calls `scope:'global'`**; app caches and the draft are cleared on `SIGNED_OUT`; Back shows no private data; offline log-out behaviour as the spec decides |
| E9 | `next` guard | `/auth/callback?next=//evil.example`, `/\evil`, `https://evil.example`, `javascript:alert(1)`, `%2F%2Fevil.example`, a `next` with a tab or newline all land on Home; `next=/book?x=1` is kept |
| E10 | super_admin gate (S8) | signed out → log in; `user`, `pro`, `host` get the 403 "not authorized" view with **no console data in the DOM or any network response**; `super_admin` sees the console password step; a role removed mid-session ends the page on the next call (mock returns 403) |
| E11 | iOS PWA fallback | with `pendingConfirmation` set, a `visibilitychange` shows Log in with the banner and the draft is intact; the other-browser page shows the 3 steps; emulated `navigator.standalone = true` |
| E12 | Offline and slow network | each form shows the offline notice, keeps entries, disables submit with an explanation, recovers on reconnect; a throttled request shows a spinner then a result, no double submit |
| E13 | Session expiry | expired access token refreshes silently once; a refresh failure returns to log in with the draft kept |
| E14 | Accessibility extras | 320 px width and 200% text in EN and ES; reduced motion; reduced transparency; dark mode contrast; 44 px targets; focus not hidden by the keyboard |
| E15 | Strings | every key in `en.json` also in `es.json`, no unresolved `{placeholder}`, ES layouts do not truncate |

### 3.4 Secret scans (CI, fail the build)

- **Strict set** (any hit fails): `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `service_role` in code, `sb_secret_`, `sk-ant-`, `github_pat_`, `ghp_`, `sk_live_`, `sk_test_`, `rk_live_`, `whsec_`. Run on the working tree (`git grep`, plus gitleaks) **and** on `dist/` after the build, and on the `netlify.toml`, `.env.example` and test fixtures.
- **Allow-list for the name only:** docs, `.claude/`, `knowledge/` and the guard tests mention `SUPABASE_SECRET_KEY` and `sb_secret_` as prohibitions (they are how D6 is explained and tested). The scan therefore matches **value shapes** everywhere (`sb_secret_[A-Za-z0-9_-]{20,}`, `github_pat_[A-Za-z0-9_]{20,}`, `ghp_[A-Za-z0-9]{30,}`, `sk-ant-[A-Za-z0-9_-]{20,}`, `sk_(live|test)_[A-Za-z0-9]{20,}`, `rk_live_`, `whsec_[A-Za-z0-9]{20,}`), and the **bare names** only outside a named path allow-list (`docs/**`, `.claude/**`, `knowledge/**`, `tests/**/guard*`, `CLAUDE.md`). `dist/` and `netlify/**` get no allow-list.
- A self-test plants each pattern in a temp file and proves the scan fails; and proves a clean tree passes.
- `.env`, `.env.*` (except `.env.example`) must not be tracked; `.env.example` holds names only, and never `SUPABASE_SECRET_KEY`.
- Because Approve commits straight to `main` (D2), the same scan runs on `main` after every push and on the proposal's files before QA says go.

### 3.5 Cross-checks (docs and examples must not drift)

A small Vitest or node script (`tests/docs-sync/`) that fails on drift:
1. **03 §2 SQL equals the knowledge example.** Extract the `profiles` table, the trigger function, the `revoke`/`grant` lines and the two policies from [03 §2](03-architecture.md#2-supabase-free-plan) and from `knowledge/supabase-auth-engineer/examples/01-profiles-auth.sql`; compare columns, writable columns (the update grant), trigger body, schema revokes and policy names. Today they differ (see the go/no-go notes).
2. **04 §3.6 path lists equal `knowledge/agent-console-engineer/examples/02-path-policy.mjs`** (`ALLOW_GLOBS`, `DENY_GLOBS`), the `llm-safety` skill, and 06 §12. Parse the bullet lists, normalize, compare as sets. Includes `src/auth/**`.
3. **The path validator's tests** cover: `src/auth/client.ts`, `netlify/functions/x.ts`, `supabase/migrations/x.sql`, `docs/decisions.md`, `public/sw.js` refused at save and at commit.
4. **The build-plan exit tests map to tests:** each bullet under "Exit test" in [07](07-build-plan.md) has an ID in `tests/exit-test-map.md` (phase → test file → status). A phase is not "go" while a bullet has no test or a manual-check owner.
5. **Specs to tests:** every Gherkin scenario in S1–S8 carries a tag (`@S4`) that a Playwright test title or a Vitest `describe` references; the script lists scenarios with no test.
6. Every `Exit test` ID, `P`, `G` and `E` row above has a file; the script prints the gaps.

### 3.6 Build-plan exit tests to suites

| Phase | Exit test | Covered by |
|---|---|---|
| 0 Accounts and setup | SMTP from own domain with SPF/DKIM, redirect allow-list, Google on the preview project, `netlify env:list` has no secret key, docs-only commit does not build | Manual (lead + Vera + Nell), plus 3.4 and a `netlify.toml` check; the ignore rule is tested by a script that evaluates it on sample diffs |
| 1 Schema and RLS | `supabase db reset && supabase test db`, the listed pgTAP cases, Security Advisor clean | 3.1 P1–P18; Advisor is a manual check |
| 2 Auth UI | S1–S7 on iPhone, Pixel, desktop in EN and ES; `//evil.example`; axe; no secrets in `dist/` | 3.3 E1–E15, 3.4; VoiceOver/TalkBack manual |
| 3 Function guard | the 401/403/503 matrix, warm-instance test, forged price ignored, 0 rows → 404, 429 with `Retry-After` | 3.2 G1–G18 plus `bookings-create` tests with P16 |
| 4 Console gate | every console route matrix, demotion, deleted sessions, 6th approval, stale and double approve, path refusals, three-layer kill switch, previews return 503 | 3.2 G14–G15, path-policy unit tests, console function tests with mocked Claude and GitHub |
| 5 Payments | `apply_stripe_event` refusals, mocked Stripe amounts and idempotency key, Stripe test-mode run | pgTAP, Vitest, one manual test-mode run |

### 3.7 Manual real-device checks (once per release, results in the go/no-go report)

- VoiceOver on iPhone: sign up, log in, forgot, reset, log out, the 403 view; announcements for errors and the resend countdown.
- TalkBack on a mid-range Android: the same flows; Samsung Internet smoke test.
- Cloudflare Turnstile on real devices: it loads under the CSP, passes in EN and ES, and does not block assistive technology (3.3.8).
- iOS Mail one-time-code autofill into the 6-digit field.
- The confirmation and reset email link opening in Safari while the app is installed (the iOS installed-app problem, auth-flow §6), then returning to the app.
- Continue with Google from the installed PWA and the return into it; cancel from the Google screen.
- Real email: arrives from the custom domain, EN and ES render, link tracking off, mail-scanner pre-click does not consume the link.
- Password managers fill sign-up and log-in; paste is allowed.

### 3.8 Known gaps and not yet testable

- Real pgTAP is not installed in this sandbox; the plain-SQL harness stands in until `supabase test db` runs in CI.
- Google's consent screen and Auth's real rate limits can only be checked by hand.
- Open items that change tests: password minimum 12 vs 8 (O-password), TOTP for `super_admin` (O1, adds an `aal2` case to G15), roles `host`/`pro` rules (spec Q1–Q3), whether Argus also denies `docs/06-security.md` (O6).

## 4. Definition of done (for every feature an agent builds)

1. Unit + RLS + E2E tests added or updated and passing on the deploy preview.
2. axe shows no serious or critical violations. Keyboard and VoiceOver smoke test done.
3. English and Spanish strings present.
4. No new secrets on the client side (the CI secret scan passes).
5. Lighthouse budgets met on mobile.

## Sources

- [W1] W3C — What's new in WCAG 2.2: https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/
- [W2] W3C — WCAG 2.2: https://www.w3.org/TR/WCAG22/
- Supabase — Managing user data (profiles trigger): https://supabase.com/docs/guides/auth/managing-user-data
- Supabase — Row Level Security: https://supabase.com/docs/guides/database/postgres/row-level-security
- Deque — axe-core / @axe-core/playwright: https://github.com/dequelabs/axe-core-npm
- Playwright — Emulation (devices): https://playwright.dev/docs/emulation
- Supabase — Testing your database (pgTAP): https://supabase.com/docs/guides/database/testing
- Supabase — Local development: https://supabase.com/docs/guides/local-development
- Lighthouse CI: https://github.com/GoogleChrome/lighthouse-ci
- MDN — Progressive web apps: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps
- Netlify — Deploy previews: https://docs.netlify.com/deploy/deploy-types/deploy-previews/
