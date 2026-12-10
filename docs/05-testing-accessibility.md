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

## 3. Auth test plan (D6, D7, D8, D9, D10)

> Plan only; no test code exists yet. Owner: Tessa. Inputs: [03 §2 and §5](03-architecture.md), [04 §3 and §3.4](04-agent-console.md), [06](06-security.md), [07 build plan](07-build-plan.md), [decisions D9 and D10](decisions.md), [ADR 0002](adr/0002-stripe-webhook-verification.md), [specs/auth-requirements.md](specs/auth-requirements.md) (S1–S8, §10), [specs/auth-flow.md §4.11, §4.12, §9.0 and §11](specs/auth-flow.md).
> **Map of the new rounds (2026-12-08):** aal2 and the console session (3.9), TOTP screens (3.10), the 12-character password and the N1 settings read-back (3.11), budget errors (3.12), the Stripe webhook and `apply_stripe_event` (3.13), release gates (3.14). Tested shapes to copy: `knowledge/supabase-auth-engineer/examples/` (`01-profiles-auth.*`, `02-function-guard.*`).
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
| P13 | **Catch-all over `pg_proc`**: list every `prosecdef` function outside `pg_catalog`/`information_schema`/Supabase-owned schemas | each has `proconfig` containing `search_path=` (empty); `has_function_privilege('anon', oid, 'execute')` is false unless the name is on a short, reviewed exception list (today: none; once phase 5 lands, exactly `apply_stripe_event`, signed off by Argus per ADR 0002; `keepalive` is `security invoker`); `has_function_privilege('public', ...)` is false; `private.handle_new_user` is not executable by `anon`/`authenticated`. A new function with no entry fails the test |
| P14 | Same catch-all for tables: every table in `public` has `relrowsecurity = true` | none without RLS |
| P15 | `bookings`: `has_table_privilege('authenticated', 'public.bookings', 'insert'/'update'/'delete')` and column privilege on `price_cents`, `status` | all false; a direct `insert` and `update bookings set price_cents` give `42501`; `anon` cannot select |
| P16 | `create_booking` pricing | the stored `price_cents` equals `quote_price(...)` for the same inputs and `service_prices` rows; changing a `service_prices` row changes the next booking; a caller-supplied price argument does not exist or is ignored; another user's property is refused; inactive service refused; `anon` cannot execute (`42501`); a `pro` calling it as customer follows the role rule in the spec |
| P17 | `accept_job`, `start_job`: wrong role, stranger, wrong status | refused; an RPC that touches 0 rows raises, never returns success |
| P18 | `service_prices`: `anon` and `authenticated` read active rows only; no write grant | `42501` on write |

**Later pgTAP files (`supabase/tests/database/`):** `08_booking_expiry.test.sql` (D11: the payments flag, who can change it, release rule and cap, `accept_job` L-c, the go-live script and its F14 pre-flight of unpaid open work only, 61 assertions); `09_provider_model.test.sql` (ADR 0003: pros, services, availability, applications, eligibility, `list_available_pros`, `assign_pro`, the pro RPCs, `accept_job` step 6b cases 22 to 26, the rate limit (`rate_limited`, 60 per hour and 300 per day), the 5-assignment cap, reserved pro names, audit rows with `db_user`, and the scan that no public function takes a payments-flag argument, 296 assertions); `10_service_areas_seed.test.sql` (the Census ZIP seed, 9 assertions). Locally: `supabase/tests/run-local.sh` (592 assertions in 9 files).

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
| G14 | **Order** (06 §11.2, 04 §3; with D10.3 the console order is kill switch → `getUser` → role → `aal2` → cookie → CSRF → limits → validation; the `aal2` step is tested in 3.9). Spy on each stage. Kill switch off → 503 with auth, role, limiter and validation never called. Bad token with a bad body and an exhausted limit → 401 (no validation error leaked). Wrong role with an exhausted limit → 403 and the limiter is not charged. Valid caller over the limit with a bad body → 429, not 400. Valid caller, bad body → 400 | the order is kill switch → auth → role → rate limit → validation |
| G15 | Console routes only, **at `aal2` with a verified factor** (the `aal2` cases are 3.9): valid `super_admin` token but no `__Host-cc_console` cookie → 401 `console_session_required`; cookie `sub` differs from the token's user → 401; idle over 30 min or over 8 h → 401; POST without `X-Console-CSRF`, with a foreign `Origin` or `Sec-Fetch-Site: cross-site` → 403 `csrf_failed` | per 04 §3.2 |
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
| E6 | Sign-up email code path | The field accepts **6 to 10 digits** (tested at 6, 8 and 10; fewer than 6 and more than 10 refused), paste works, `autocomplete="one-time-code"`, wrong code keeps the field with a message, resend. The Auth setting is 10 digits (D10.1), so the 10-digit path is the one that must pass first. The authenticator code (always 6 digits) is a different field, tested in 3.10 |
| E7 | Google (S5) | button calls `signInWithOAuth({provider:'google'})` with the exact `redirectTo`; mocked return to `/auth/callback?code=` signs in; cancel (`error=access_denied`) returns to the form with the cancel message; slow state after 8 s; same email through password and Google gives one profile |
| E8 | Log out (S3) | **Log out calls `scope:'local'`** (other-device session in the mock stays valid); **Log out of all devices calls `scope:'global'`**; app caches and the draft are cleared on `SIGNED_OUT`; Back shows no private data; offline log-out behaviour as the spec decides |
| E9 | `next` guard | `/auth/callback?next=//evil.example`, `/\evil`, `https://evil.example`, `javascript:alert(1)`, `%2F%2Fevil.example`, a `next` with a tab or newline all land on Home; `next=/book?x=1` is kept |
| E10 | super_admin gate (S8) | signed out → log in; `user`, `pro`, `host` get the 403 "not authorized" view with **no console data in the DOM or any network response**, and never see the authenticator screens or any hint that a second factor exists; `super_admin` at `aal2` sees the console password step; a `super_admin` at `aal1` goes to the authenticator screen (3.10), **not** the "not authorized" view; a role removed mid-session ends the page on the next call (mock returns 403) |
| E11 | iOS PWA fallback | with `pendingConfirmation` set, a `visibilitychange` shows Log in with the banner and the draft is intact; the other-browser page shows the 3 steps; emulated `navigator.standalone = true` |
| E12 | Offline and slow network | each form shows the offline notice, keeps entries, disables submit with an explanation, recovers on reconnect; a throttled request shows a spinner then a result, no double submit |
| E13 | Session expiry | expired access token refreshes silently once; a refresh failure returns to log in with the draft kept |
| E14 | Accessibility extras | 320 px width and 200% text in EN and ES; reduced motion; reduced transparency; dark mode contrast; 44 px targets; focus not hidden by the keyboard |
| E15 | Strings | every key in `en.json` also in `es.json`, no unresolved `{placeholder}`, ES layouts do not truncate |

### 3.4 Secret scans (CI, fail the build)

- **Strict set** (any hit fails): `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `service_role` in code, `sb_secret_`, `sk-ant-`, `github_pat_`, `ghp_`, `sk_live_`, `sk_test_`, `rk_live_`, `whsec_`. Run on the working tree (`git grep`, plus gitleaks) **and** on `dist/` after the build, and on the `netlify.toml`, `.env.example` and test fixtures.
- **Allow-list for the name only:** docs, `.claude/`, `knowledge/` and the guard tests mention `SUPABASE_SECRET_KEY` and `sb_secret_` as prohibitions (they are how D6 is explained and tested). The scan therefore matches **value shapes** everywhere (`sb_secret_[A-Za-z0-9_-]{20,}`, `github_pat_[A-Za-z0-9_]{20,}`, `ghp_[A-Za-z0-9]{30,}`, `sk-ant-[A-Za-z0-9_-]{20,}`, `sk_(live|test)_[A-Za-z0-9]{20,}`, `rk_live_`, `whsec_[A-Za-z0-9]{20,}`), and the **bare names** only outside a named path allow-list (`docs/**`, `.claude/**`, `knowledge/**`, `tests/**/guard*`, `CLAUDE.md`). `dist/` and `netlify/**` get no allow-list.
- A self-test plants each pattern in a temp file and proves the scan fails; and proves a clean tree passes.
- **New names since D9 and D10** (names only, from `.env.example`): `STRIPE_WEBHOOK_SECRET`, `STRIPE_DB_SECRET`, `STRIPE_RESTRICTED_KEY` may appear in docs, `.env.example` and function code that reads them, but a **value** never: `whsec_`, `sk_live_`, `sk_test_`, `rk_live_` and `rk_test_` shapes fail everywhere. `STRIPE_DB_SECRET` is 64 hex characters and has no prefix, so the scan also fails on any 64-hex string next to the name in the repo or `dist/`. The Management API token (`sbp_` shape) is added to the strict set. Test fixtures use obviously fake values (`whsec_test_fixture` is shorter than the 20-character rule on purpose, and is on a named fixture allow-list that the self-test also covers).
- `.env`, `.env.*` (except `.env.example`) must not be tracked; `.env.example` holds names only, and never `SUPABASE_SECRET_KEY`.
- Because Approve commits straight to `main` (D2), the same scan runs on `main` after every push and on the proposal's files before QA says go.

### 3.5 Cross-checks (docs and examples must not drift)

A small Vitest or node script (`tests/docs-sync/`) that fails on drift:
1. **03 §2 SQL equals the knowledge example.** Extract the `profiles` table, the trigger function, the `revoke`/`grant` lines and the two policies from [03 §2](03-architecture.md#2-supabase-free-plan) and from `knowledge/supabase-auth-engineer/examples/01-profiles-auth.sql`; compare columns, writable columns (the update grant), trigger body, schema revokes and policy names. Today they differ (see the go/no-go notes).
2. **04 §3.6 path lists equal `knowledge/agent-console-engineer/examples/02-path-policy.mjs`** (`ALLOW_GLOBS`, `DENY_GLOBS`), the `llm-safety` skill, and 06 §12. Parse the bullet lists, normalize, compare as sets. Includes `src/auth/**`.
3. **The path validator's tests** cover: `src/auth/client.ts`, `netlify/functions/x.ts`, `supabase/migrations/x.sql`, `docs/decisions.md`, `public/sw.js` refused at save and at commit.
4. **The build-plan exit tests map to tests:** each bullet under "Exit test" in [07](07-build-plan.md) has an ID in `tests/exit-test-map.md` (phase → test file → status). A phase is not "go" while a bullet has no test or a manual-check owner.
5. **Specs to tests:** every Gherkin scenario in S1–S8 carries a tag (`@S4`) that a Playwright test title or a Vitest `describe` references; the script lists scenarios with no test.
6. Every `Exit test` ID, `P`, `G`, `E`, `A`, `T`, `W`, `B`, `S`, `X` and `RG` row above has a file; the script prints the gaps.
7. **Copy and strings drift:** the budget banner texts in 04 §3.4 equal the `en.json` and `es.json` values; the `mfa_required` and `budget_reached` codes named in 03, 04 and the specs equal the codes in the guard and client code; the support address is one string everywhere.
8. **Stripe vector:** `tests/fixtures/stripe-vector.json` is the only copy of the canonical test vector; the Vitest and pgTAP tests both read it.

### 3.6 Build-plan exit tests to suites

| Phase | Exit test | Covered by |
|---|---|---|
| 0 Accounts and setup | SMTP from own domain with SPF/DKIM/DMARC, redirect allow-list, Google on the preview project, `netlify env:list` has no secret key, docs-only commit does not build, the N1 and password settings read back on live and preview | Manual (lead + Vera + Nell), plus 3.4, 3.11 and 3.14 RG3, RG5, RG6; the ignore rule is tested by a script that evaluates it on sample diffs |
| 1 Schema and RLS | `supabase db reset && supabase test db`, the listed pgTAP cases, Security Advisor clean | 3.1 P1–P18; Advisor is a manual check |
| 2 Auth UI | S1–S7 on iPhone, Pixel, desktop in EN and ES; `//evil.example`; axe; no secrets in `dist/`; the authenticator screens; Maria's sign-off | 3.3 E1–E15, 3.10 T1–T17, 3.11 W1–W7, 3.4, RG1; VoiceOver/TalkBack manual |
| 3 Function guard | the 401/403/503 matrix, warm-instance test, forged price ignored, 0 rows → 404, 429 with `Retry-After` | 3.2 G1–G18 plus `bookings-create` tests with P16 |
| 4 Console gate | every console route matrix, demotion, deleted sessions, `aal1` refused, a new session invalidates the cookie, 6th approval, stale and double approve, path refusals, budget errors, three-layer kill switch, previews return 503 | 3.2 G14–G15, 3.9 A1–A15, 3.12 B1–B12, path-policy unit tests, console function tests with mocked Claude and GitHub; RG4 |
| 5 Payments | `apply_stripe_event` refusals, mocked Stripe amounts and idempotency key, Stripe test-mode run | 3.13 S1–S16 (Vitest) and X1–X13 (pgTAP), one manual test-mode run |

### 3.7 Manual real-device checks (once per release, results in the go/no-go report)

- VoiceOver on iPhone: sign up, log in, forgot, reset, log out, the 403 view; announcements for errors and the resend countdown.
- TalkBack on a mid-range Android: the same flows; Samsung Internet smoke test.
- Break-glass reset on the preview project (§3.15, F19); required before console go-live.
- Cloudflare Turnstile on real devices: it loads under the CSP, passes in EN and ES, and does not block assistive technology (3.3.8).
- iOS Mail one-time-code autofill into the sign-up code field (10 digits), and the authenticator app (or iCloud Keychain) filling the 6-digit authenticator field on iPhone and Android; scan the QR, enter the key by hand, and set the phone clock 2 minutes off to see the clock hint (3.10).
- VoiceOver and TalkBack on 4.11 and 4.12: the QR alt text, the manual key read aloud, "Key copied.", the error announced once.
- The confirmation and reset email link opening in Safari while the app is installed (the iOS installed-app problem, auth-flow §6), then returning to the app.
- Continue with Google from the installed PWA and the return into it; cancel from the Google screen.
- Real email: arrives from the custom domain, EN and ES render, link tracking off, mail-scanner pre-click does not consume the link.
- Password managers fill sign-up and log-in; paste is allowed.

### 3.8 Known gaps and not yet testable

- Round 3 (06 §14.1): constant-time comparison inside the RPC is covered only by review and a body-reading test of the double-HMAC step; Stripe's real behaviour on cancel and capture is not testable in CI; that the Vault secret stays out of Supabase's own logs is covered only by Argus's review.

- Real pgTAP is not installed in this sandbox; the plain-SQL harness stands in until `supabase test db` runs in CI.
- Google's consent screen and Auth's real rate limits can only be checked by hand.
- Decided since the last version (D10): password minimum is 12 (3.11), TOTP for every `super_admin` is required (3.9, 3.10), custom SMTP, support address and Maria's Spanish sign-off are launch gates (3.14). `docs/06-security.md` is always denied to the console (D13.3, closes O6) and the daily Claude budget is 150 cents of estimated spend with 1,000,000 tokens as a backstop (D13.1, closes O4). Still open and changing tests: roles `host`/`pro` rules (spec Q1–Q3), the exact name and value format of several Auth settings (3.11, Vera), whether `logout` is exempt from `aal2` (A13), and whether `maxRetries` is 0 for budget errors (B4).
- **ADR 0002 is accepted only for the verification location.** The write design (the HMAC RPC, the ledger, the allow-list) awaits Argus, Penny and Rowan, so 3.13 will change with it. One contradiction is already known: a non-`usd` currency is `CS422` in §3 step 1 but `rejected_mismatch` in step 7 and in the ADR's own Verification list (X5).
- The read-back of Auth settings needs the lead's Management API token, which must never be in CI. It stays a manual, recorded check; nothing in CI proves the live project's settings.
- The real shape of `getUser()` (the `factors` list) and of an `aal2` token is taken from the docs; until someone records it from the preview project, the A-tests rest on an assumption (3.9, contract check).
- The Spanish console copy in 04 §3.1 and §3.4 (MFA, budget banners) is **outside** the sign-in strings Maria is gating (D10.7 covers sign-in). Someone should decide who reviews it; the tests only check that the keys exist.
- Nothing in CI can prove that the Stripe DB-side HMAC comparison is constant-time, that Supabase's real rate limits behave as documented, or that real emails pass SPF, DKIM and DMARC.

### 3.9 `aal2` and the console session (D10.3, 04 §3, §3.1, §3.2)

Vitest, same fake `createClient` as 3.2, plus a token factory that mints test JWTs with chosen `aal`, `session_id`, `sub` and `exp`, and a fake `getUser()` that answers with a chosen `factors` list. Console order under test: kill switch → `getUser()` → role (fresh) → **`aal2`** → cookie → CSRF → limits → validation. Every case also asserts the later stages were **not** called.

| # | Case | Expected |
|---|---|---|
| A1 | `super_admin`, token `aal: "aal1"`, one verified TOTP factor | **403 `mfa_required`**; handler, cookie check, CSRF, limiter and validation never called |
| A2 | `super_admin`, token with **no `aal` claim** (and with `aal: null`, `""`, `"AAL2"`, `2`, an array) | 403 `mfa_required` (a missing or odd value is `aal1`; only the exact string `aal2` passes) |
| A3 | `super_admin`, token `aal2`, but `getUser()` lists **no verified factor**: `factors` empty, `factors` missing or `undefined`, only an **unverified** factor, only a verified non-TOTP factor | 403 `mfa_required` each time (fail closed; this is the stale-JWT case after the lead removes the factor) |
| A4 | **Non-admin at `aal1`**: `user`, `pro`, `host`, and a user with no profile row | 403 `forbidden`; the body, status and headers are **byte-identical** to the same user at `aal2`; the word `mfa` appears nowhere in the response (04 §3: the role check runs before the `aal` check, so a non-admin never learns a second factor exists) |
| A5 | **A new session invalidates the console cookie.** Log in at `aal2` in session S1 (cookie carries `session_id` S1). Sign in again: new token, session S2, `aal1` → 403 `mfa_required`. Do TOTP: S2 is now `aal2`. Send the **old cookie** | 401 `console_session_required`; `Set-Cookie` clears `__Host-cc_console`; the old `sid` is in the revoked list (Blobs `console-sessions`); presenting the old cookie again, even with the old S1 token, stays 401. A fresh console login at S2 works and gets a new `sid` |
| A6 | **`session_id` mismatch.** Cookie has a valid signature, valid `sub`, within idle and absolute limits, but its `session_id` differs from the token's | 401 `console_session_required`, `sid` revoked, cookie cleared. Also: the token has **no `session_id` claim** → 401; the cookie has `aal` other than `aal2` or no `aal` → 401 |
| A7 | `sub` mismatch (cookie of admin A, token of admin B, both `aal2` and both real `super_admin`) | 401; admin A's `sid` is not revoked by B's request |
| A8 | Order proof: `aal1` with **no cookie** → 403 `mfa_required` (not 401). `aal2` with no cookie → 401 `console_session_required`. Valid `aal2` and cookie, missing CSRF header → 403 `csrf_failed` | confirms `aal2` is checked before the cookie, the cookie before CSRF |
| A9 | The `aal` value is read **only from the token that `getUser()` just verified.** Forged: `aal2` in the request body, a header, a query string, the cookie, `user_metadata` or `app_metadata`; a token with `aal2` and a tampered signature (Auth answers `403 bad_jwt`); a `getUser()` that returns a user with a different id than the token's `sub` | each is 403 `mfa_required` or 401 `invalid_token`; never 200 |
| A10 | Refresh inside the same session: new access token, same `session_id`, `aal2` kept | cookie still valid (no forced re-login every hour) |
| A11 | **Factor removed mid-session:** request 1 passes at `aal2` with a factor; the fake `getUser()` then returns no factors while the old token (still `aal2`, still before `exp`) is reused | request 2 is 403 `mfa_required` |
| A12 | `POST /api/console/login`: `aal1` → 403 `mfa_required` **before** the password is looked at (the scrypt spy is not called, the failure counter is not charged); the refusal writes **one audit entry** (04 §3.1); `aal2` plus a wrong password → the normal failure path and counter; `aal2` plus the right password → cookie issued with `aal: "aal2"` and the token's `session_id` | per 04 §3.1 |
| A13 | **Route inventory:** a test enumerates every console route and function (the `/api/console/:action` router, `agent-chat`, the job start and `jobs/:id` poll, proposal read, Approve, Reject, Revert, `session`, logout) and runs each at `aal1`. Only routes on a named exception list may differ (today: the kill-switch-off 503, and `logout`, if Linus decides a signed-in admin at `aal1` may clear the cookie). A new route with no row fails | 403 `mfa_required` for every non-exception route |
| A14 | Fail closed: Auth outage, timeout or 5xx during `getUser()` | 503 `auth_unavailable`; never 200 and never 403 |
| A15 | Errors and logs: the 403 body is `{error:"mfa_required"}` and nothing else (no factor ids, no `aal` values, no token); logs hold the user id and code, not the token | assert on captured output |

Client routing on `mfa_required` is browser-side (E-rows in 3.10): `listFactors()`, no verified factor → enroll screen, a verified factor → challenge screen, then **one** retry; no loop.

**Enrollment order (D10.3, proposed default):** a fake-DB sequence test: a new user enrolls and verifies TOTP at `aal1` while still role `user` → the lead's SQL grants `super_admin` → first console call needs `aal2` again (the enrolling session was `aal2` only if verify ran in it; a fresh sign-in is `aal1`) and passes after TOTP. A `super_admin` who already has a verified factor cannot **add a second one at `aal1`** (Vera confirms the Auth rule; this is a contract check on the recorded response, run once by hand against the preview project).

**Recovery (lost authenticator):** the break-glass path in 06 §16 item 4 (b): **demote first**, then remove factors and delete sessions (§3.15). Vera writes the SQL. The runbook test runs it in the local stack **as the database owner (never `service_role`)** on a seeded admin: the verified factor row is gone; the guard then answers 403 `mfa_required` for that admin's old `aal2` token (A11) and the UI shows enrollment (4.11). The statement is read-only toward anyone else (a second seeded admin keeps their factor).

**Contract check (manual, once, preview project):** the real `getUser()` response carries `factors` with `status` and `factor_type`, and a real `aal2` token carries `aal` and `session_id`. The fakes above copy this shape from the docs ([S1][S2] in 04); if the real response differs, the fakes are wrong and every A-test is meaningless. Record the observed JSON keys (no values) in the go/no-go report.

### 3.10 TOTP screens: E2E with axe (auth-flow §4.11 and §4.12; `tests/e2e/auth/mfa.spec.ts`)

Projects iPhone 15, Pixel 7, desktop; **EN and ES** (ES strings are pending Maria, 3.14, but layout and behaviour are testable now). Mock `**/auth/v1/factors**`, `.../challenge`, `.../verify` and `**/auth/v1/token**` with `page.route`; the mock accepts one fixed code (`123456`) and answers the error codes from auth-flow §5 (`mfa_verification_failed`, `mfa_challenge_expired`, `over_request_rate_limit`). Use `serviceWorkers: 'block'`. axe (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`; fail on serious or critical) runs in **every state** in the table, in light and dark.

| # | Screen and case | Checks |
|---|---|---|
| T1 | 4.11 enroll, first load | `mfa.enroll` called **once** with `factorType: 'totp'` and `friendlyName: 'CleanConnect'`; loading state is `aria-busy` with no spinner under reduced motion; `h1` has focus; tab order is Back, Help, QR, key, Copy key, Open in app, code field, button; the recovery note is in the DOM **before** the primary button and has no checkbox |
| T2 | 4.11 QR and key | QR `<img>` has the exact `alt` (EN and ES); the `alt`, every attribute and the page title **do not contain the secret** (compare with the mock's secret); the manual key is selectable text in groups of four; "Copy key" is `<button type="button">` and announces "Key copied." once in a polite status; the `otpauth:` link is present on the mobile projects; the QR sits above the key at 320 px |
| T3 | Code field attributes (4.11 and 4.12) | `type="text"`, `inputmode="numeric"`, `pattern="[0-9]*"`, **`autocomplete="one-time-code"`**, `maxlength="7"`, a real label, no `onpaste` handler, not `readonly` |
| T4 | **Paste** | Paste `123456`, `123 456`, `123456 ` (trailing space), and ` 123 456 ` into the field (clipboard permission granted; also `dispatchEvent(new ClipboardEvent('paste'))` for WebKit): the value is stripped to six digits and the button enables. Paste `12345` (5) and `1234567` (7 digits) and `abc123`: the button stays disabled and no digits beyond six are accepted. Paste is never blocked (the paste event is not default-prevented) |
| T5 | **One-time-code autofill** | Set the field value with a simulated autofill (`fill`, then an `input` event with `inputType: 'insertReplacementText'`) and confirm the same stripping and enabling; confirm the attribute from T3 is what the platform keys on. Real iOS and Android autofill is a manual check (3.7) |
| T6 | **No auto-submit** | Type the sixth digit, wait 2 s: **zero** verify and challenge requests were sent and the button is enabled. Only a click or Enter on the form sends one request. A paste of six digits also sends nothing until submit. Double-click on Verify sends **one** verify (the button disables while pending) |
| T7 | Wrong code | `mfa_verification_failed` shows `auth.mfa.error.invalid` under the field; `aria-invalid="true"`, `aria-describedby` points at the message; the text is selected and focus stays in the field; the message is announced once in a polite `role="status"` (count live-region updates); the QR and key are unchanged (4.11). After **three wrong codes in a row** the clock hint line is added; a correct code or a page reload resets the count |
| T8 | Expired | `mfa_challenge_expired` shows `auth.mfa.error.expired`; the next submit creates a **fresh challenge** (the mock counts `challenge` calls: one per submit) |
| T9 | Rate limited | 429 `over_request_rate_limit` (and `mfa_verification_rejected`) shows `auth.mfa.error.rateLimited`; field and button disabled; the entered text is kept; the text contains no "locked"; the "Contact the project lead" line stays on 4.12 |
| T10 | Enroll fails, offline | `mfa.enroll` 500 → `auth.mfa.error.setupFailed` with Try again; the retry first unenrolls the **unverified** factor (mock sees the delete before the new enroll); `context.setOffline(true)` → `auth.error.offline`, button `aria-disabled`, entries kept |
| T11 | Success | Verify ok → session `aal2` → a polite "Authenticator is on." (4.11) → the person lands on the D8 console password step, then Agents. Secret is gone from memory after success (the page no longer has the secret in any DOM node) |
| T12 | **Leak checks** | The secret appears in **no URL, `localStorage`, `sessionStorage`, cookie, console message, or request body or URL** other than the enroll **response**; `next` is stored in `sessionStorage`, never in the URL; the page response has `Cache-Control: no-store` and `Referrer-Policy: no-referrer` |
| T13 | 4.12 challenge | `super_admin` at `aal1` with a factor lands on `/auth/mfa` straight after Log in and when typing the Agents or console URL; no "skip", no "remember this device" control exists (assert by role and text); a lost authenticator shows plain text "contact the project lead" with **no link and no email address**; Log out is a real button and calls `scope:'local'` |
| T14 | **Routing from a 403** | The mock console returns `403 mfa_required`: with no verified factor the browser goes to 4.11, with one to 4.12; after success it retries the request **once** and returns to "next"; if the mock keeps answering 403, the app shows the screen again and makes **no** further request automatically (count requests). A **non-admin** getting 403 `forbidden` sees the "not authorized" view and never 4.11 or 4.12 |
| T15 | Race | Factor removed by the lead while on 4.12 → the next verify returns "no factor" → the app goes to 4.11 |
| T16 | Accessibility extras | 320 px and 200% text in EN and ES (no clipping, the QR does not sit beside the key); targets at least 44 px high (Verify, Copy key, Log out); focus never hidden behind the keyboard or a sticky bar; reduced motion and reduced transparency; dark-mode contrast of the QR tile and the key; keyboard-only pass; no timer of ours on screen (3.3.8) |
| T17 | Strings | every `auth.mfa.*` key exists in `en.json` and `es.json` with the same placeholders; the ES copy says "6 dígitos" where the EN says "6-digit"; status of each ES key is checked by the Spanish gate (3.14) |

Manual, with a real authenticator app (3.7): scan the QR, type the key by hand, paste the code from the app, iOS Keychain autofill, and a drifting clock (set the phone 2 minutes off, see the clock hint after three tries).

### 3.11 Password 12 and the N1 settings read-back (D10.1, D10.5; 06 §5, §6)

**Rule:** at least 12 characters, with a lowercase letter, an uppercase letter and a digit. The client check is only a courtesy; the Auth server setting is the control, so both are tested and the server one is **read back**, not assumed.

**Client (Vitest on the shared validator, then Playwright on the screens).**

| # | Case | Expected |
|---|---|---|
| W1 | Length boundary: 11 characters with all three classes; 12; 13; 72 | 11 refused, 12 and above accepted. Length counts **characters**, not bytes: 12 characters including an accented letter or an emoji count as 12 |
| W2 | Each class missing in turn (no lowercase, no uppercase, no digit), with 12 or more characters | refused with a message that names what is missing (EN and ES), not a generic "invalid" |
| W3 | Only spaces or symbols padding to 12; leading and trailing spaces; a password that equals the email | the spaces count only if the validator says so (decision recorded in the test); never trimmed silently, because the server would hash a different string |
| W4 | One validator, three screens | sign-up, reset (`/auth/reset`) and change-password (profile) all import the same function; a test greps the three modules for the import and fails if one carries its own regex |
| W5 | Screens show the rule | the helper text says "12 characters, with a lowercase letter, an uppercase letter and a number" (EN) on sign-up, reset and change-password; ES text present; `aria-describedby` links it to the field; the show/hide control and paste work |
| W6 | Server says no | mock `signUp` or `updateUser` returns `weak_password` (HTTP 422) for a string the client accepted: the screen shows `auth.error.weakPassword` (sign-in: link to Forgot), the entries are kept, the password is not logged. Mock Auth answering **success** to an 8-character password is not a pass condition; see the read-back and the preview smoke below |
| W7 | Log in with an old short password (an account created before the rule) | sign-in succeeds or maps `weak_password` per the spec; the screen never says the password "is too short" to an unauthenticated visitor in a way that reveals the account |

**Server setting read-back (the real control).** Names come from the Management API config (`GET /v1/projects/{ref}/config/auth`); the repo notes confirm `rate_limit_verify` and `smtp_*` only, so Vera confirms each name and value format (for example how `password_required_characters` spells lower, upper and digit) against the API schema before the checklist is final.

1. Run on **both** the production and the preview project. The token belongs to the lead and is **never in the repo or in CI**, so this is a **manual pre-launch check** run on the lead's computer. The script prints only setting names and values, never the token.
2. Expected values, from D10.1 and the skills:

| Setting | Expected |
|---|---|
| `password_min_length` | 12 |
| `password_required_characters` | lowercase, uppercase and digit (the exact string is Vera's to confirm) |
| `mailer_otp_length` | 10 |
| `mailer_otp_exp` | 900 (a lower value is also acceptable; higher fails) |
| `rate_limit_verify` | 10 (per 5 minutes per IP; the fixed burst of 30 is a Supabase property, D10.1) |
| `mailer_autoconfirm` | false (email confirmation on) |
| `smtp_host`, `smtp_admin_email`, `smtp_sender_name` | set; the sender is on the CleanConnect domain; not empty (custom SMTP, D10.2) |
| `rate_limit_email_sent` | above the 30 per hour default |
| `site_url` and `uri_allow_list` | production: exactly the `/auth/callback` and `/auth/reset` URLs of the production site, **no wildcard, no preview URL, no localhost** (06 §4); preview project: its own URLs only |
| TOTP enroll and verify settings | on; phone MFA off (names to confirm) |
| Secure password change, current password required | on |

3. **Compare logic is unit tested without any network:** Vitest feeds recorded and hand-made response fixtures to the comparison function: all good passes; each single wrong value fails by name; a missing key fails (never "undefined equals ok"); the output never contains a token-shaped string.
4. **Behaviour smoke on the preview project** (real calls, manual, once): sign up with an 11-character password → `weak_password`; 12 characters missing an uppercase → refused; a valid one → accepted and the email shows a 10-digit code. This proves the server is enforcing, not just reporting.
5. Record both read-backs (values only, date, who ran it) in the release notes. A value that differs between live and preview fails the check unless the difference is on the allowed list (the URLs).

### 3.12 Anthropic budget errors (04 §3.4)

Vitest with a stubbed `fetch` or SDK client that returns Anthropic error shapes; no real calls. Subjects: `isBudgetError()` in `_lib/console/claude.ts`, the chat function, the background job loop, the Blobs `budgets` store (fake in memory, strong consistency), and the console UI (Playwright with mocked `/api/console/*`).

| # | Case | Expected |
|---|---|---|
| B1 | **400 usage-limit message.** HTTP 400, `type: "invalid_request_error"`, message starting "You have reached your specified API usage limits" (also with leading whitespace, and with a longer tail) | `isBudgetError()` true |
| B2 | **429 `enforced_spend_limit_reached`.** HTTP 429 with `error.details.error_code: "enforced_spend_limit_reached"`; and an `Anthropic.EnforcedSpendLimitReachedError` instance | `isBudgetError()` true |
| B3 | **Not budget errors** (they stay `agent_error` or their own path): a 400 `invalid_request_error` with another message (forced `tool_choice`, assistant prefill, bad schema), one whose message merely contains "usage limits" later in the text; a plain 429 `rate_limit_error` with no `error_code`; 401, 403, 413, 500, 529; a network error; a malformed error body | `isBudgetError()` false; no flag written |
| B4 | **No retry.** Count upstream calls and our own retries. 400 case: exactly **one** upstream call. 429 case: our code starts **no** call of its own; the SDK may retry a 429 at most twice (assert total ≤ 3 and report the count; Linus decides whether `maxRetries: 0` is better for this error) | the chat and job loops never begin a second step or turn |
| B5 | **The flag is set.** After B1 or B2 the store holds `anthropic_blocked_until` = 00:00 UTC on the 1st of next month (tested with fake timers on 15 Dec, 31 Dec → 1 Jan of the next year, 31 Jan, 28 Feb, and a leap year); written **once** when hit twice concurrently; one audit entry with no token, prompt or key in it | as 04 §3.4 item 4 |
| B6 | **While the flag is set:** chat and job start return `429 budget_reached` with a `Retry-After` header **before** calling Claude (the Claude stub has zero calls). The refusal comes after kill switch, `getUser`, role and `aal2`, so a non-admin or an `aal1` admin never sees it. After the date passes (fake timers) calls go through; clearing the flag by hand lets calls through | |
| B7 | **Chat stream:** the stream ends with `{"error":"budget_reached"}`; the body never contains the Anthropic message text, the words "usage limits", a request id or a stack trace | assert on the raw body |
| B8 | **Background job:** a budget error at step 3 of 5 → the checkpoint is saved, `status:"error"` with code `budget_reached`, steps 4 and 5 are never called, the stall detector does not later report `stalled`, and resuming while the flag is set returns 429 | |
| B9 | **`budget_reached` is shown, EN and ES** (Playwright, mocked): chat answers `budget_reached` → the banner shows the exact 04 §3.4 text with `{date}` filled (America/New_York display; first of next month), in a polite status region; Send and Start job are disabled; nothing retries by itself (the request count stays at 1 after 10 s and after a reload that re-reads the `session` action, which still reports the block); the daily-budget message (`token_budget_exhausted`) is a **different** banner with its own EN and ES text; axe clean; 320 px and 200% text | |
| B10 | **Approve, Reject and Revert still work at the limit.** With the flag set and the Claude stub throwing on any call: Approve (mock GitHub, 200 and a commit URL), Reject, and "Revert last agent commit" (builds a proposal without Claude) all succeed through the full gate; their buttons are enabled in the UI; the Claude stub has zero calls | |
| B11 | **`session` action:** shows tokens used today and the estimated month spend as an **integer number of cents** (`Number.isSafeInteger`), plus whether the flag is set and until when; the estimate never goes negative or `NaN` when `usage` is missing | |
| B12 | Logs: the raw provider error message and `Authorization` header are not logged | assert on captured output |

Open for Linus: the daily token budget (1,000,000) can exhaust $50 in 3 to 13 days (04 §3.4); that is a product choice, not a test, but B6 and B9 cover both banners.

### 3.13 Stripe webhook and `apply_stripe_event` (D9, ADR 0002 "Verification")

**All mocked. No real Stripe call in CI**: `stripe.webhooks.generateTestHeaderString` signs test requests; the Stripe retrieve call is a `fetch` stub; the Supabase RPC is a recording fake in Vitest, and the real function runs only in pgTAP on the local stack. Penny owns the final allow-list and transitions; these tests move with her table. The shared test vector (one canonical string and its HMAC, in `tests/fixtures/stripe-vector.json`) is read by both Vitest and pgTAP so the TypeScript and SQL builders cannot drift.

**Function (Vitest, `netlify/functions/stripe-webhook.ts`).**

| # | Case | Expected |
|---|---|---|
| S1 | Method other than `POST` | 405; nothing else runs |
| S2 | Body over 64 KB: sent with a `Content-Length`, **and** chunked with no length header (counted from the stream); exactly 64 KB passes the gate | 413 `payload_too_large`; the HMAC and `constructEvent` spies are **never called** before the cap |
| S3 | **Bad signature:** missing header, empty, malformed, wrong secret, one byte of the body changed, the header of a different body, `v0` scheme only | **400 `invalid_signature`**; the Stripe-retrieve stub, the RPC fake and every Supabase `fetch` have **zero calls**; nothing is parsed before success |
| S4 | **Stale timestamp:** `t` = now − 301 s; now − 299 s; a future `t` (now + 301 s) | 301 s old → 400 and zero downstream calls; 299 s passes. A `t` 301 s ahead → 400 as well (`constructEvent` alone lets it pass; the function adds its own `|now − t| > 300 s` check, ADR 0002 §3 step 3), zero downstream calls |
| S5 | **Event type not on the allow-list**, valid signature (`customer.created`, `invoice.paid`, `payment_intent.succeeded.x`, wrong case) | **200 `{received:true}`**; zero Stripe-retrieve calls and **zero database calls** |
| S6 | Allow-listed event: the RPC receives the **retrieved** amount, currency and status, not the event's (event says 100, retrieve says 5000); `p_ts` is now; `p_sig` equals the shared vector's HMAC for the same inputs; every argument matches the format rules | |
| S7 | Raw body is used exactly as received: a body with odd whitespace, key order and non-ASCII characters still verifies (a re-serialised body would not) | |
| S8 | Retrieve outcomes: Stripe 5xx, timeout or 429; object not found | 5xx, timeout, 429 give 503 `retry_later` and no RPC call; not found gives 200, an alert logged as `stripe_object_not_found`, and no RPC call |
| S9 | RPC outcomes (ADR §5): `applied`, `stale`, `duplicate`, `rejected_not_found`, `rejected_mismatch`, `needs_cancel` | 200 `{received:true}` (the last three also log an alert code) |
| S10 | RPC raises `CS401`, `CS408`, `CS422` | 500 `internal` and an alert |
| S11 | RPC raises `40001`, `40P01`, `55P03`, `57014`, any class `08` or `53` code, or the network call fails | 503 `retry_later` |
| S12 | **2xx only after the RPC resolves:** the fake RPC returns a deferred promise; the handler's response promise stays pending until it resolves | |
| S13 | Config: `STRIPE_WEBHOOK_SECRET`, `STRIPE_DB_SECRET` or `STRIPE_RESTRICTED_KEY` missing → 500 before any processing, and the response and logs name no value. The RPC is called with the **publishable key and no user Bearer**; the startup refusal for any Supabase secret key (G13) applies here too | |
| S14 | Logs and responses: never the body, the `Stripe-Signature` header, a secret, or card data; only the event id, type, outcome and a request id | assert on captured output |
| S15 | Guard exception list (G17): `stripe-webhook` is on the named list and is the only handler with no user guard besides scheduled and HMAC-triggered functions | |
| S16 | The same event delivered twice, and two events for one booking out of order | each returns 200; the fake RPC gets both; the stale one is the RPC's decision (pgTAP X4, X6), not the function's |

**pgTAP on `public.apply_stripe_event`** (local `supabase test db` stack; seed as the database owner; the test inserts a known Vault secret, and a second as `stripe_db_secret_next`; calls run as `anon` with `set local role anon`; HMAC computed in the test with `extensions.hmac`).

| # | Case | Expected |
|---|---|---|
| X1 | Privileges: `authenticated` and `public` cannot execute; `anon` can; `prosecdef` true; `proconfig` has the empty `search_path` | `authenticated` call gives `42501`; P13 lists it as the **one** reviewed `anon` exception |
| X2 | **Bad HMAC → `CS401`:** wrong secret; one field altered under the old signature (each of the ten fields in turn); uppercase hex; empty, null or truncated `p_sig`; a signature for another event id | `CS401`; **no ledger row, no booking change** |
| X3 | **Stale → `CS408`:** `p_ts` 61 s old; 61 s ahead; 59 s on either side passes the time check. A stale call with a **bad** signature still gives `CS408` (cheap checks first), and a bad format with a stale time gives `CS422` | no ledger row |
| X4 | **Duplicate event id is a no-op:** the same call twice returns `duplicate` the second time, one ledger row, the booking and the audit row changed once. A second call with the **same event id but different fields and a valid signature** is also `duplicate`: the first write wins | |
| X5 | **Amount mismatch:** `p_amount_cents` ≠ the booking's `total_cents`; wrong PaymentIntent id; booking not found. A dispute amount ≤ `total_cents` is accepted, > `total_cents` is `rejected_mismatch`. A well-formed currency other than `usd` is `rejected_mismatch` (final in ADR 0002; a malformed one is `CS422`), booking unchanged | `rejected_mismatch` or `rejected_not_found` recorded in the ledger, booking unchanged |
| X6 | **Forward-only:** `requested` → secured works once; an older status arriving later (new event id) → `stale`, unchanged; `payment_failed` or `canceled` after capture never un-completes a job; a secured payment for an **`expired`** booking → `needs_cancel` and the booking is **not** revived | |
| X7 | **`anon` cannot touch `stripe_events`:** `select`, `insert`, `update`, `delete` as `anon` and as `authenticated` → `42501`; `relrowsecurity` true; no policies; `has_table_privilege` false for both roles on every action. The RPC returns only an outcome word from the allowed set (never a row, a secret or a count) | |
| X8 | Format checks → `CS422`: a pipe character in any field, a non-UUID or uppercase booking id, a bad id prefix, negative amount, an amount over Penny's maximum, a 10,000-character field (length cap before any hashing), a status with digits, a type **not on the allow-list even with a valid signature** | no ledger row |
| X9 | Rotation: a call signed with `stripe_db_secret_next` is accepted during the overlap and the old one too; with both removed the function **fails closed** (never accepts) | |
| X10 | **Atomic:** force a failure after the ledger insert (a fixture trigger that raises on the booking update) | the ledger row is rolled back too |
| X11 | Writes come from the table, not the call: an event whose amount equals `total_cents` never changes `total_cents`; `account.updated` changes only the pro's `charges_enabled` and `payouts_enabled` | |
| X12 | One audit row per applied event (06 §13 item 8); none for a duplicate or a refusal that raises | |
| X13 | The shared vector: the SQL canonical string and HMAC for the vector's inputs equal the stored expected values (the Vitest side asserts the same file) | |

Not testable in CI, so reported as gaps: that the comparison is constant-time in effect (a review item for Argus; the double-HMAC technique is checked by reading the function body in a test that looks for the double-HMAC step), and real delivery from Stripe. Manual, once, Stripe **test mode** on the preview project: quote, book, hold, see `payment_secured_at` set, resend the same event from the Dashboard and see `duplicate`.

**Round 3 additions (Argus S11 and S6, 06 §14.1). New id prefixes avoid clashes with S1–S16 and X1–X13.**

| Id | Suite | Test |
|---|---|---|
| W1 | Vitest (source scan, fails the build) | Only `netlify/functions/_lib/stripe-writes.ts` mentions `STRIPE_SECRET_KEY`, `paymentIntents.cancel`, `paymentIntents.capture` or `refunds.create`; the webhook routes and core never import it. A planted violation in a scratch copy must fail the scan |
| W2–W6 | Vitest, Stripe mocked | One test per write path: the `bookings-create` stale-row sweep, `bookings-cancel` on `requested`, `release_hold`, the `complete_job` capture, the `cancel_booking` late-fee capture. Variants: another booking's `metadata.booking_id`, `eur`, a different amount; for captures also `capture_cents` null, 0 or above `amount_capturable`. Expect `409 payment_mismatch`, **zero** Stripe write calls, one `stripe_write_mismatch` alert (booking id, action, route, check name; never the other intent's id); no detail in the body. The sweep instead skips the id with the alert and still creates the new booking |
| W7 | Vitest | Retrieve fails (5xx, timeout, 429) → `503 payment_unavailable`, no write; a 404 is a failed check (409) |
| W8 | Vitest + `tsc` type-test | Retrieve uses `STRIPE_RESTRICTED_KEY`, the write uses `STRIPE_SECRET_KEY`, only after every check, with its idempotency key; a write function given a plain object instead of a `VerifiedIntent` fails to compile (`@ts-expect-error`) |
| A1 | pgTAP, as `authenticated`, known test Vault secret | `attach_payment`: no or wrong proof → `CS401`; `ts` 61 s old or ahead → `CS408` (59 s passes); a proof for booking A used on B → `CS401`; a proof for another user → `CS401`; another customer's booking → `not_found`; a second different id → `payment_already_attached`; the same id twice is a no-op; a booking not `requested` or over 30 minutes old is refused; bad id formats refused before the HMAC; `anon` → `42501`; not on the `anon` exception list |
| A2 | Vitest on `bookings-create` | The browser body never carries an intent id (ignored or rejected); the client secret is returned only after `attach_payment` succeeds; a failed attach cancels the intent from this request (idempotency key `booking-<id>-release`) and answers `503 payment_unavailable`; if that cancel fails too, an alert is raised |
| V1 | Vitest + pgTAP, shared `tests/fixtures/stripe-vector.json` | Both canonical strings (`cc-stripe-v1`, `cc-attach-v1`) give the stored HMAC in TypeScript and SQL, with the key as the 32 **decoded** bytes. The "must NOT match" value (hex text used as key) is produced by neither side. A secret not matching `^[0-9a-f]{64}$` (uppercase, 63/65 chars, `zz`) throws `stripe_config_invalid` in TypeScript and raises `CS401` (never `CS422`) in SQL. `MAX_PAYMENT_CENTS` equals the fixture number |
| M1 | Vitest | `stripeMode()`: `rk_live_` → live, `rk_test_` → test; throws on `sk_live_`, `sk_test_`, `whsec_`, typos, empty or missing, and on a live key outside the Production context; never defaults. On a throw both webhook routes and the write helper answer `500 misconfigured`, raise `stripe_config_invalid` after the signature check (an unsigned request still gets `400` first) and make no Stripe re-fetch or RPC call |
| K1 | pgTAP | `anon` and `authenticated` cannot read `vault.secrets` or `vault.decrypted_secrets`, and cannot select, insert, update or delete `public.stripe_events` (`has_table_privilege` loop, extends X7) |
| K2 | pgTAP + Vitest | Every error path of `apply_stripe_event` and `attach_payment` (`CS401`, `CS408`, `CS409`, `CS422`, mismatches): `message`, `detail`, `hint`, `context` never contain the test secret, the computed or given HMAC, or the canonical string. Function logs, responses and alert entries never contain the secret, `sig`, or `sk_`/`rk_` values (extends S14) |
| K3 | pgTAP | `apply_stripe_event` and `attach_payment` are `volatile` (POST only; a GET is refused, so arguments never sit in a URL); a catalog test fails if any other function taking `p_sig` is not volatile |
| K4 | pgTAP | `max_payment_cents()`: execute revoked, `anon` and `authenticated` get `42501`; `create_booking` and `apply_stripe_event` still work; not on the 06 §13 exception list |

X5 asserts `rejected_mismatch` for a well-formed non-`usd` currency (final in ADR 0002); a malformed currency is `CS422`.

### 3.14 Release gates (auth-requirements §10, D10)

These are **launch** gates, not per-push checks. They run in a separate `release-gates` workflow (and by hand), are **red until the evidence exists**, and are never skipped or loosened to turn them green. Tessa's go/no-go lists each one as met or not met.

| Gate | Evidence Tessa requires | How it is checked |
|---|---|---|
| **RG1 Spanish approved by Maria** (D10.7, auth-flow §9.0) | All four rows of the sign-off table (9.1 to 9.9, 9.10 and 9.11, 9.12, 10.1 to 10.6) have a name and a date and no longer say "pending"; Maria's approval is quoted in the release notes | A script reads the §9.0 table and fails on an empty approver, an empty date or the word "pending". A **hash manifest** (`tests/release/es-auth-approved.json`: key → SHA-256 of the ES value) is written **only when the lead tells Tessa the sign-off is complete**; the test then fails if any `auth.*` ES key is missing from it or its value changed afterwards (a changed string needs Maria again). Layout tests (E14, T16) do not wait for the gate |
| **RG2 Support mailbox live** (D10.6) | `support@cleanconnect.com` exists, is monitored, and an outside test message gets a reply; the owner is named | Automated: every `support@` string in `src/i18n/*.json`, the email templates and the help text equals exactly this address (no typo, no other domain), and `auth.help.contact` exists in EN and ES. DNS: an MX record for the domain. Manual: send one message from an outside account and attach the reply to the release notes |
| **RG3 SMTP live on live and preview** (D10.2) | Real sign-up and reset emails arrive from the custom domain on **both** projects | Read-back of the `smtp_*` settings (3.11); manual real send on each project: SPF, DKIM and DMARC show `pass` in the received headers; the sender is on the CleanConnect domain; link tracking is off; the sign-up email shows a **10-digit** code; EN and ES render; the support address is present; the hourly send cap is above 30. DNS check of the SPF, DKIM and DMARC records |
| **RG4 TOTP enrolled for every `super_admin`** (D10.3) | The number of `super_admin` rows equals the number of those users with a **verified TOTP factor**; each also has a second authenticator (04 §3.1 backup); each has signed in once and reached the console through 4.12 | The lead runs a **read-only** `select` in the SQL editor as the database owner (never `service_role`) joining `public.profiles` (role `super_admin`) to `auth.mfa_factors` (type `totp`, status `verified`); a super_admin with no row fails the gate. The output (ids and counts, no secrets) goes in the release notes. Plus the 3.9 and 3.10 suites green, and one smoke on the preview project: an `aal1` admin gets `mfa_required` |
| **RG5 Password rule in force** (auth-requirements §10.4) | The read-back shows 12 characters with the three classes on both projects, and the sign-up and reset screens show the rule | 3.11 read-back and preview smoke; W1 to W5 green |
| **RG6 Email-code controls (N1)** (D10.1) | `mailer_otp_length` 10, `mailer_otp_exp` ≤ 900, `rate_limit_verify` 10 on both projects | 3.11 read-back |
| **RG7 Secrets and settings** | `dist/` and the repo clean of value shapes and the bare `SUPABASE_SECRET_KEY` outside the allow-list (3.4); `netlify env:list` has no Supabase secret key and no console variable in the Deploy Preview context | CI scan plus the lead's `netlify env:list` output in the release notes |

Evidence goes in the release notes with a date and the person who checked it. A gate that cannot be tested by a machine is a named person and a dated entry, never a silent pass.

### 3.15 Manual: break-glass reset on the preview project (F19; console go-live gate)

Runs on the **preview** Supabase project with a throwaway `super_admin` test user, never production. It follows 06 §16 item 4, part (b), "Lost authenticator: the break-glass path".
1. Precondition: the test user is `super_admin` with a verified TOTP factor and an open console session.
2. **Demote first** (`role = 'user'`). The next console request returns `403 forbidden`; `private.role_changes` shows the demote.
3. Remove the factors. 4. Delete the user's sessions; the old token is refused, so no `aal2` token outlives the reset.
5. Open enrollment. 6. Enroll two authenticators. 7. Check at least 2 verified factors.
8. Re-grant `super_admin` with the factor-checked SQL; with no verified factor the same SQL updates 0 rows.
9. Lock enrollment again (verify only); a new enrollment attempt is refused.
10. Sign in and reach the console through the TOTP step.

During the window a password-only login gets `forbidden` and never reaches the console. Evidence: a dated entry with who ran it and the `role_changes` rows, in the go/no-go report. Reported "not met" until run; never skipped.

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
- Supabase — MFA and TOTP (aal claims, enroll, challenge, verify): https://supabase.com/docs/guides/auth/auth-mfa and https://supabase.com/docs/guides/auth/auth-mfa/totp (as cited in 04 [S1][S2])
- Supabase — Management API, auth config (`GET`/`PATCH /v1/projects/{ref}/config/auth`): https://supabase.com/docs/reference/api/v1-get-auth-service-config (setting names to be confirmed by Vera before the 3.11 checklist is final)
- Anthropic — rate limits, spend limits and errors: https://platform.claude.com/docs/en/api/rate-limits and https://platform.claude.com/docs/en/api/errors (as cited in 04 [A1][A2])
- Stripe — Webhooks, signatures and `generateTestHeaderString`: https://docs.stripe.com/webhooks (as cited in ADR 0002 [S2])
- Playwright — Network mocking, accessibility testing: https://playwright.dev/docs/mock and https://playwright.dev/docs/accessibility-testing
- MDN — Progressive web apps: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps
- Netlify — Deploy previews: https://docs.netlify.com/deploy/deploy-types/deploy-previews/
