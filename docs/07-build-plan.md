# 07 — Build plan: sign-in, roles, the function guard, the console gate, payments

> Owner: software-architect (Lloyd). Date: 2026-12-08. Status: plan; nothing is built yet.
> Inputs: [decisions.md](decisions.md) (D1–D10 and the open items), [03-architecture.md](03-architecture.md), [04-agent-console.md](04-agent-console.md), [06-security.md](06-security.md), [ADR 0002](adr/0002-stripe-webhook-verification.md), [specs/auth-requirements.md](specs/auth-requirements.md).
> The orchestrator (Conrad) runs each phase. Each phase has one owner who answers for its exit test; helpers are listed after the owner. Experts hand work to each other only through the orchestrator.

## How to read this plan

- Phases run **in order**: each one's exit test is the next one's entry condition. Within a phase, tasks with no dependency run in parallel on separate files.
- **Exit test** = what QA (Tessa) runs before saying "go" for the phase. Security (Argus) signs off on every phase, because all of them touch auth, data, functions, the console or money.
- **Blocked by** lists the open questions that must be answered first. If one is still open, the phase starts only with the parts it does not block.
- **Deploys** = expected production deploys (Netlify Free: about 20 a month, warn at 15, block at 18). Docs, `supabase/`, `tests/`, `knowledge/` and `.claude/` changes do not deploy (the `ignore` rule, 03 §3).

## Overview

```mermaid
flowchart LR
  P0["0. Accounts and setup<br/>lead + Vera + Nell"] --> P1["1. Schema and RLS<br/>Rowan + Vera"]
  P1 --> P2["2. Auth UI<br/>Piper + Wren + Vera"]
  P1 --> P3["3. Function guard,<br/>quote, booking create<br/>Vera + Nell"]
  P2 --> P4["4. Console gate<br/>Linus"]
  P3 --> P4
  P3 --> P5["5. Payments<br/>Penny"]
  P4 -.-> P5
```

Phases 2 and 3 can run in parallel once phase 1 passes: they touch different files (`src/auth/`, pages and i18n vs `netlify/functions/`).

| Phase | Owner | Deploys | Blocked by (open) |
|---|---|---|---|
| 0. Accounts and setup | Project lead, with Vera (Supabase Auth settings) and Nell (Netlify) | 1 (headers + ignore rule) | Google Cloud ownership (spec Q9) |
| 1. Schema and RLS | Rowan (schema), Vera (`profiles`, trigger, role guard) | 0 | Roles (spec Q1–Q3); price table values (Marco, Penny) |
| 2. Auth UI | Piper (pages), with Wren (flows, EN/ES), Sable (visual), Vera (`src/auth/`) | 1–2 | Terms consent (spec Q6); OTP wording (spec Q5). Gate: Maria approves the Spanish (D10.7) |
| 3. Function guard, quote, booking create | Vera (`_lib/guard.ts`), with Nell (`_lib/http.ts`, `_lib/ratelimit.ts`, function config) | 1 | None (payment part is phase 5) |
| 4. Console gate | Linus, with Nell (rules, env vars) | 1–2 | None: O4 and O6 closed by D13 (2026-12-10) |
| 5. Payments | Penny, with Rowan (webhook RPC, Vault, pgcrypto) | 2–3 | O7 scheduled data jobs; Supabase Pro; legal and tax advice. Webhook design: D9, ADR 0002 |

Total: about 6–9 production deploys across the phases. Batch each phase into as few approvals as possible.

---

## Phase 0. Accounts and setup

**Owner:** the project lead (only the lead can open these accounts and dashboards). Vera prepares the exact settings; Nell prepares Netlify. Nothing here is code an agent can commit.

**Tasks**
1. **Two Supabase Free projects:** production, and a separate preview project with test data only (06 §4). Both on the new API keys (publishable key; **no secret key is created or copied anywhere**, D6).
2. **Custom SMTP** (D10.2, required before launch): choose the transactional provider during implementation; a sending domain with SPF, DKIM and DMARC; link tracking off; set the Auth email limit to 30 per hour. Built-in Supabase mail reaches only team members, so real users cannot sign up without this.
3. **Support mailbox** (D10.6): create `support@cleanconnect.com` and make sure it receives mail. It is the contact address in the email templates, help and error copy (Wren).
4. **Google OAuth client** (type Web) in a Google Cloud project the lead owns: consent screen with the real name and logo, brand verification started; the only authorized redirect URI is `https://<project-ref>.supabase.co/auth/v1/callback`. The Google client secret goes into the Supabase dashboard only.
5. **Redirect URLs** (Auth → URL Configuration), production project: Site URL = `https://<prod>`; allow-list exactly `https://<prod>/auth/callback` and `https://<prod>/auth/reset`. No wildcards, no previews, no `localhost`, no query strings. The preview project gets its own list, and the Netlify deploy-preview, branch and local contexts point `SUPABASE_URL`, the publishable key and the CSP `connect-src` at the preview project only (03 §2–§3).
6. **Supabase Auth settings** (06 §§5–10):
   - Confirm email **on**.
   - **Email-code launch requirements (D10.1; 06 §6, finding N1, High; each one blocks launch):** email OTP length **10** (Management API `mailer_otp_length`; one value for every email code); email OTP expiry **900 s** (`mailer_otp_exp`); `/verify` rate limit **10 per 5 min per IP** (`rate_limit_verify`). The Auth server accepts the emailed recovery and sign-up codes at `/verify` even when no template shows them, with no CAPTCHA, so these three are the only controls.
     - **Verify first:** before changing anything, Vera confirms each setting name, unit and allowed range in the official Supabase docs (Management API reference and Auth rate limits) and records the links. Any setting that turns out to be unsupported goes back to the lead before launch.
     - **Then apply** to the production **and** the preview project: in the dashboard where it is shown; otherwise the lead sends `PATCH /v1/projects/{ref}/config/auth` (Management API token held by the lead, never in the repo). Read each value back with `GET`.
   - Passwords (D10.5): minimum **12** characters in the dashboard, lower + upper + digits; secure password change **on**; require current password **on**. Same on the preview project.
   - **MFA:** not required for `super_admin` since D14 (2026-12-12; D10.3 superseded). Leave TOTP as set; phone MFA stays off.
   - Manual linking **off**; anonymous sign-ins **off**.
   - CAPTCHA: **Cloudflare Turnstile** on sign-up, sign-in and reset (secret in the Supabase dashboard).
   - Refresh-token rotation and reuse detection **on** (default); access-token lifetime 3600 s (default).
   - Leaked-password protection: **not available on Free** (O5); turn on at the Pro upgrade.
7. **Email templates** in EN and ES (confirmation, reset), copy by Wren, short, one button, plain link, "ignore if you didn't ask", and `support@cleanconnect.com` as the help contact. The Spanish versions go to Maria for approval (D10.7).
8. **Netlify:** env vars per 03 §3 (the four public values with the Builds scope; secrets with the Functions scope only; console secrets in the Production context only); the Stripe names from D9 wait for phase 5; the exclusion-form `ignore` rule; the CSP with `connect-src` pinned to the project host; `Referrer-Policy: no-referrer` on `/auth/*`.
9. **Anthropic spend limit** (D10.4): set the monthly limit to **$50** in the Anthropic Console.
10. **`super_admin` accounts** (D14, replacing the TOTP enrollment of D10.3): the lead grants `super_admin` by SQL to **at most 2** accounts, each a named person, and records them; no authenticator (D14) and no console password (D15) is required. The lead **turns on 2-Step Verification on the Google account** she signs in with and **uses a unique email password** (strongly recommended by D15: that sign-in is the only thing in front of the console), and starts the **weekly role check** (a read-only `select` of the `super_admin` rows and the week's `private.role_changes`, the console audit log, and, until the D15 restore point, `netlify env:list` showing no `GITHUB_TOKEN`).

**Exit test**
- Sign up with an address that is **not** a project team member: the confirmation email arrives from the custom domain and passes SPF, DKIM and DMARC.
- A test email to `support@cleanconnect.com` arrives.
- Sign-up with an 11-character password is refused; 12 characters with lower, upper and digit is accepted (production and preview).
- The Anthropic Console shows a $50 monthly limit.
- **Email-code settings (N1, D10.1):** the verify-first links are recorded; `GET /v1/projects/{ref}/config/auth` (lead, with the Management API token) shows `mailer_otp_length` = 10, `mailer_otp_exp` = 900 and `rate_limit_verify` = 10 on production and on the preview project. A sign-up on the preview project sends a confirmation code of exactly 10 digits. A burst of wrong-code `POST /auth/v1/verify` calls from one IP gets `429` within the first 31 tries (the source burst is 30; if the hosted service lets more through, record the number and tell Vera). A recovery code older than 900 s is refused with `403 otp_expired`.
- The production project's Redirect URLs list has exactly two entries. A reset or OAuth request with a `redirectTo` outside the allow-list (including a deploy-preview URL) is sent to the Site URL, not to that address.
- A deploy preview's CSP `connect-src` names the preview project's host, not the production host.
- Continue with Google completes on the preview project.
- `netlify env:list` shows no `SUPABASE_SECRET_KEY` and no `sb_secret_` value; the four public values are the only ones with the Builds scope.
- A docs-only commit does not build; a root `*.html` change does.

**Blocked by:** Google Cloud ownership and brand verification (spec Q9). Everything else is decided (D10): the SMTP provider is picked during this phase; the email-code settings, the 12-character minimum and the support mailbox need only the lead's dashboard, Management API or mail-domain access, and must be done before any real user signs up.

---

## Phase 1. Schema and RLS

**Owner:** Rowan (`supabase-integration-expert`) for the schema; Vera (`supabase-auth-engineer`) for `profiles`, the signup trigger and the role guard. Argus reviews every `security definer` function.

**Tasks** (migrations in `supabase/migrations/`, tests in `supabase/tests/`; these paths are console-denied)
1. `public.profiles` (`role`, `display_name`, `locale`), the `private.handle_new_user()` trigger, column grants, the **role guard trigger** (`private.guard_role()`) and the **`private.role_changes` audit** (`private.log_role_change()`), exactly as 03 §2 (06 §3).
2. `public.service_prices` (reference data, integer cents; `select` for `anon` and `authenticated` on active rows; no API writes).
3. `public.pros`, `public.properties`, `public.bookings` and `public.reviews` with RLS. Every table starts with `revoke all ... from anon, authenticated` and gets back only the grants in 03 §2: `pros` public columns only (no client grant on `stripe_account_id` or `background_check_status`); **no insert, update or delete grant on `bookings` for `authenticated`**; the partial unique slot index; `bookings.payment_secured_at`.
4. RPCs: `public.quote_price(...)` (`security invoker`, `stable`, `set search_path = ''`, at most 10 add-ons), `public.create_booking(...)` (`security definer`, with the caller lock, the 30-minute stale-hold release and the cap of 3 open unpaid bookings, 03 §5.3) and `public.attach_payment(p_booking_id, p_intent_id, p_ts, p_sig)` (HMAC proof under `STRIPE_DB_SECRET`; the client never supplies the PaymentIntent id, ADR 0002 §8.7), `public.accept_job` and `public.start_job` (pro only), `public.keepalive()` (`security invoker`, `set search_path = ''`, returns 1, reads no table, only `anon` may execute).
5. The catch-all pgTAP tests: over `pg_proc` (06 §13 item 11; every function in `public`, invoker or definer, has `search_path=''`), and over `information_schema.role_table_grants` (RLS on every table in `public` and `private`; `anon` holds no insert, update or delete grant on any `public` table).

**Exit test**
- `supabase db reset && supabase test db` is green locally.
- pgTAP covers:
  - `profiles`: sign-up with `{"role":"super_admin"}` metadata still gets `user`; `display_name` is capped at 80 and an unknown `locale` becomes `en`; a user cannot change `role` (`42501`); user A cannot read user B's profile.
  - Role guard and audit: a `security definer` test function that sets a role inside a request with JWT claims fails with `42501`; a role change from the SQL editor (no claims) writes one row to `private.role_changes`.
  - Grants: `anon` can read `pros` public columns but `select stripe_account_id from pros` fails with `42501`; a pro cannot update `rating` or `active`.
  - Bookings: direct insert into `bookings` and `update bookings set price_cents` fail with `42501`; `create_booking` refuses another user's property, and its price equals `quote_price` for the same inputs; `anon` cannot execute `create_booking`.
  - **Booking limits (M4):** a fourth open unpaid booking fails with `open_booking_limit`; after the oldest unpaid booking's `created_at` is moved back 31 minutes, it becomes `expired` on the next `create_booking`, which then succeeds, including on the expired booking's slot; 11 add-ons fail with `invalid_input`.
  - The catch-all tests pass, with only `keepalive` (and `quote_price`) executable by `anon`.
- Supabase Security Advisor shows no warnings.

**Blocked by:** spec Q1–Q3 (keep `host` reserved; `pro` granted by hand; host who is also a pro). The price table values (Marco, with Penny for fees and rounding). Without them, seed test values only. The booking limits (3 open unpaid, 30 minutes) are build-ready defaults; Penny and Marco confirm the numbers, and the SQL tests stay the same shape.

---

## Phase 2. Auth UI

**Owner:** Piper (`pwa-mobile-expert`) for pages. Wren (`ux-designer-apple-hig`) for flows and EN/ES copy; Sable for the visual layer; Vera for `src/auth/` (client factory, callback, reset).

**Tasks**
1. `src/auth/client.ts`: the only `createClient` call (PKCE, `detectSessionInUrl: false`). Lives in `src/auth/`, which the console cannot edit.
2. Pages: sign up, log in, forgot, `/auth/callback` (code exchange, `replaceState`, then `next` from `sessionStorage` through the same-origin guard; never from the URL), `/auth/reset` (exchange, new password, `signOut({ scope: "others" })`), account (log out with `scope: "local"`; "log out of all devices" with `scope: "global"`).
3. The booking draft survives the sign-up detour (browser storage plus a draft id); the "email confirmed, please log in" fallback when the confirmation link opens in another browser or outside the installed iOS PWA.
4. Turnstile widget on sign-up, log-in and forgot, with an EN/ES label.
5. EN/ES strings for every message in spec §§4 and 6, with the neutral messages (sign-up with an existing email, forgot password, wrong email or password), the 12-character password rule and `support@cleanconnect.com` as the help contact.
6. ~~MFA pages~~ **Removed by D14** (2026-12-12): no enroll or challenge pages; after Log in a `super_admin` goes straight to the console (no password step since D15). If TOTP is turned back on, the pages come back (D14 steps; spec 4.11 and 4.12).
7. **Spanish approval** (D10.7): Wren sends every Spanish sign-in string (pages, errors, emails) to Maria; her approval is recorded with the string-catalog version.

**Exit test**
- Playwright on iPhone, Pixel and desktop, in EN and ES, against the preview project (with a test mailbox), covers stories S1–S7: sign up → confirm → signed in as `user`; unconfirmed log-in shows the resend screen; wrong password shows the generic message; forgot → reset → old password fails and other devices are signed out; Google happy path and cancel; log out is local and Back shows no private data.
- `next` never appears in a redirect URL. `/auth/callback?next=//evil.example` ignores the query and lands on Home; a `sessionStorage` `next` of `//evil.example`, `/\evil.example` or `https://evil.example/x` also lands on Home; a valid `/book?draft=…` is honoured once and then cleared.
- axe: no serious or critical violations; VoiceOver and TalkBack smoke test of sign-up and log-in.
- The CI scan finds no secret patterns in `dist/`.
- No MFA pages (D14) and no console password step (D15): a `super_admin` at `aal1` goes from Log in to the console; no page links to `/auth/mfa`.
- **Release gate (D10.7):** Maria's written approval covers the exact Spanish string-catalog version that ships. No approval, no production deploy of the auth pages.

**Blocked by:** spec Q6 (terms and privacy consent, minimum age). Spec Q5 (remove "OTP" from the interaction-design skill wording; agent-builder). Offline log-out behaviour (spec S3) must be verified by Vera.

---

## Phase 3. Function guard, quote and booking create

**Owner:** Vera for `netlify/functions/_lib/guard.ts` (`requireUser`, `requireRole`). Nell for `_lib/http.ts` (error mapping), `_lib/ratelimit.ts` (Blobs counters) and function config. Lloyd reviews against 03 §§4–5.

**Tasks**
1. `requireUser(req, "claims" | "user")` and `requireRole(caller, role)` exactly as 03 §5.2: new client per request; checks **in code** for `aud === 'authenticated'`, `iss === ${SUPABASE_URL}/auth/v1`, `role === 'authenticated'`, a UUID `sub` and `is_anonymous !== true` (plus `getUser()` matching `sub` on super_admin routes); role read fresh; 401 vs 403; 503 on an Auth outage **or any profile-query error**; `requireRole(caller, "super_admin")` has no `aal2` step: `aal`, `amr` and factors are not checked, and no route returns `mfa_required` (D14, superseding D10.3).
2. `quote.ts`: public, Blobs throttle per hashed IP, calls `quote_price` as `anon`.
3. `bookings-create.ts`: guard → Blobs limit → validate → `create_booking` RPC → (Stripe part left as a stub for phase 5). Production flag **off** until phase 5, unless Marco wants unpaid booking requests at launch.
4. `keepalive.ts`: `@daily`, calls `public.keepalive()`.

**Exit test** (Vitest, Supabase local, no real Stripe)
- Guard: missing token → 401 `no_token`; tampered token → 401 `invalid_token`; expired → 401; a correctly signed token with `aud` ≠ `authenticated`, an `iss` from another project, `role: anon`, a non-UUID `sub` or `is_anonymous: true` → 401; token of a session deleted in `auth.sessions` → 401 on a `getUser` route; no profile row → 403; `user` on a `super_admin` route → 403 `forbidden`; `super_admin` at `aal1` or `aal2` → allowed (D14; no `mfa_required`); Auth unreachable → 503; the profile query returns an error → 503 (not 403, not success).
- **Warm-instance test:** one process, two requests from two different users; each sees only its own role and rows.
- `bookings-create` with a body that includes `price_cents` ignores it; the stored price equals `/api/quote` for the same property and service. 11 add-ons → 400 `invalid_input` from the schema, before any RPC. A fourth open unpaid booking → 409 `open_booking_limit` (the RPC's error, mapped).
- An RPC that touches 0 rows is returned as 404, not success.
- Over the Blobs limit → 429 with `Retry-After`.

**Blocked by:** nothing for the code. Nell confirms whether a scheduled function can be called by URL (06 §11.3 gap); the keep-alive is harmless either way.

---

## Phase 4. Console gate

**Owner:** Linus (`agent-console-engineer`). Nell sets the two Netlify rules and the Production-only env vars. Argus signs off before the first real Approve.

**Checklist** (moved here from the old 04 §7, updated for D6–D8)
- [ ] `scripts/build-agents-json.mjs` + `personality` frontmatter on every agent; the summary is served only to a verified `super_admin`.
- [ ] `_lib/console/runtime.ts` and `_lib/console/cookie.ts`: the gate in 04 §3 (kill switch → `getUser` → role read fresh (no `aal2` step, D14) → `__Host-cc_console` cookie bound to `sub` and `session_id` with 30 min idle / 8 h absolute → CSRF: `Sec-Fetch-Site`, `Origin` on POST, and `X-Console-CSRF` on every route after login, GET included).
- [ ] Console login: requires a `super_admin` session first (`aal1` is enough, D14); **no password (D15)**: no body read, `Origin` and `Sec-Fetch-Site` checked, 10 logins per 15 min per user and per IP (Blobs), cookie bound to `sub` and `session_id`, `login_ok` audited; `CONSOLE_PASSWORD_HASH` not read and `invalid_password` never returned.
- [ ] `_lib/ratelimit.ts` counters: chat 30/hour, jobs 10/day, **approvals 5/day**, deploys warn 15 / block 18, daily budget of 150 cents of estimated spend with 1,000,000 tokens as a backstop (D13.1, closes O4).
- [ ] Netlify **rule 1** on `agent-chat` (10 per 60 s) and **rule 2** on the `console` router (30 per 60 s).
- [ ] `_lib/paths.ts`: the canonical allow/deny lists from 04 §3.6 (with `src/auth/**` denied) + unit tests (traversal, `%2e`, backslashes, NUL, length, deny wins, ≤ 20 files, ≤ 200 KB).
- [ ] `agent-chat.ts` (streaming, `max_tokens` 4,000), the `agent-job` action + `agent-job-background.ts` (trigger signed with HMAC over `jobId.ts`, `ts` at most 60 s old, runs only a `queued` job flipped once to `running` with a strongly consistent `onlyIfMatch` write; 13-minute checkpoint; `max_tokens` 16,000), `job/:id`, `proposal/:id`.
- [ ] `approve/:id` (Git Data API, stale-base check, idempotency, audit), `reject/:id`, `logout`, `session`.
- [ ] Three-layer kill switch: provider revoke, Blobs `console-flags`, `CONSOLE_ENABLED` + redeploy; each tested.
- [ ] `/console` UI: Agents list, chat pane, job progress, escaped diff viewer with the risky-pattern flags (06 §16), Approve/Reject, the deploy and approval counters, EN/ES.
- [ ] Netlify env vars set (Functions scope, Production only); Anthropic spend limit of $50/month confirmed (D10.4). **`GITHUB_TOKEN` is not set until the D15 restore point is met** (console password and TOTP back, 05 RG8); the fine-grained PAT (D4) is created only then.
- [ ] At most 2 `super_admin` accounts, each named by the lead, and the weekly role check running (phase 0 task 10, D14) before the console is opened. No TOTP factor is required.

**Exit test** (function tests with mocked Claude and GitHub; no real calls in CI)
- Every console action and `agent-chat`: no token → 401; `user`/`pro` token → 403 `forbidden`; `super_admin` at `aal1` passes the guard (D14; no route returns `mfa_required`); `super_admin` without the console cookie → 401 `console_session_required`; cookie whose `sub` differs from the token's user → 401; idle over 30 min or past 8 h → 401; POST without CSRF token, with a foreign `Origin` or `Sec-Fetch-Site: cross-site` → 403.
- Demote the role in SQL → the next request is 403. Delete the user's sessions → the next request is 401. Demote first, then delete the sessions (the containment path, 04 §3.1) → the next request is 401, and after a re-grant and a new log-in the old cookie stays refused and `login` mints a new one (no password, D15).
- Sixth approval in a day → 429 `approvals_exhausted`. Stale proposal → 409. Second approve of the same proposal → 409 `already_committed`.
- A proposal touching `src/auth/client.ts`, `netlify/functions/x.ts`, `supabase/migrations/x.sql`, `docs/decisions.md` or `public/sw.js` is refused at save and at commit.
- Kill switch: Blobs flag off → every console route 503 within seconds, without a deploy.
- Background trigger: a bad signature, a `ts` older than 60 s, or a replay of a valid trigger for a job that is no longer `queued` → refused, and the job runs at most once.
- Deploy previews: the console returns 503 (no console secrets there).

**Blocked by:** nothing open. O4 (daily budget) and O6 (deny `docs/06-security.md`) were closed by D13 on 2026-12-10; the $50 limit is D10.4; TOTP for `super_admin` was removed by D14 and the console password by D15 (both 2026-12-12). **The first real Approve waits for the D15 restore point** (05 RG8): until the console password and TOTP are back, `GITHUB_TOKEN` stays unset and the console is read-only, or chat-only with `ANTHROPIC_API_KEY`.

---

## Phase 5. Payments

**Owner:** Penny (`payments-engineer`). Rowan writes the webhook RPC and ledger (Vault, pgcrypto); Nell adds the Stripe env names; Argus signs off; Marco confirms the business rules.

**Tasks** (Penny designs the details; constraints from D6 and 03 §5.3)
1. The Stripe step of `bookings-create`, using the amounts **returned by `create_booking`**, `metadata.booking_id`, and an idempotency key per booking.
2. **The webhook per [ADR 0002](adr/0002-stripe-webhook-verification.md) (D9):**
   - `stripe-webhook.ts` (Penny, Nell): 64 KB byte cap from the stream → `constructEvent` with `STRIPE_WEBHOOK_SECRET` and 300 s → allow-list → re-fetch with `STRIPE_RESTRICTED_KEY` → canonical string + HMAC under `STRIPE_DB_SECRET` → RPC → 2xx only after commit; `CS401`/`CS408`/`CS422` → 500, transient → 503.
   - `public.stripe_events` ledger and `public.apply_stripe_event(...)` (Rowan): `anon` only, `security definer`, `set search_path = ''`; formats → \|now − ts\| ≤ 60 s → HMAC from Vault (random-key double HMAC) → allow-list → event id once → lock → PaymentIntent id, `usd` and amount match → forward-only change. Sets `payment_secured_at`; never revives an `expired` booking (outcome `needs_cancel`).
   - Penny finalises the event allow-list, the transition table and who cancels a `needs_cancel` intent.
   - The lead creates `STRIPE_DB_SECRET` (Netlify + Vault, one value per project) and the read-only restricted key.
3. Fee rules in SQL: rounding, the 7% booking fee with the $5 minimum, the 13% / 10% commission, the Plus 3% fee.
4. Cancellation, completion and capture; pro onboarding (Account Link) and `stripe_account_id` written by a narrow RPC.
5. The pre-visit hold (a scheduled data job) and any other scheduled data job, each with its own HMAC-checked RPC (O7).

**Exit test**
- pgTAP for `apply_stripe_event` (ADR 0002, Verification): `authenticated` denied; wrong HMAC → `CS401`; `ts` 61 s off → `CS408`; altered field → `CS401`; bad format or type → `CS422`; same event id twice → `duplicate`, one change; wrong PaymentIntent id, amount or currency → `rejected_mismatch`, no booking change; backward move → `stale`; `expired` booking → `needs_cancel`, not revived; rotation value accepted; the shared canonical-string test vector matches.
- Function tests: a webhook body over 64 KB → 413 before any HMAC work; bad or old Stripe signature → 400 and no RPC call; non-allow-listed type → 200 and no RPC call; the RPC gets the **re-fetched** values; Stripe retrieve 5xx → 503; RPC error → 500 or 503; no body, header or secret in the logs.
- Function tests with a mocked Stripe: amounts in the Stripe call equal the RPC's; retries reuse the idempotency key.
- End-to-end in Stripe test mode on the preview project (manual, once): quote → book → hold → complete → capture.

**Blocked by:** Argus's sign-off on ADR 0002 (if refused, payments stay off: option C). O7 (scheduled data jobs). The Supabase Pro upgrade and legal and tax advice before real money (README key decision 8). Leaked-password protection (O5) turns on with Pro. **The D15 restore point** (console password and TOTP back, 05 RG8) before the payments flag is turned on.

---

## Security follow-ups (non-blocking, from the security re-review)

These came from Argus's re-review. None blocks the push to `main`. Each has a **gate**: the point by which it must be done. Finding N1 (the email code at `/verify`) is not here: it is a launch requirement in phase 0 and 06 §6.

| # | Severity | Follow-up | Owners | Gate |
|---|---|---|---|---|
| N2 | Medium | A customer can call `cancel_booking` directly and dodge the late-cancel fee. Compute `cancel_fee_cents` in SQL and add a trusted charge path. Until then, refuse a late cancel of a secured booking with `fee_applies`. | Penny, Rowan, Lloyd | Before payments (phase 5) |
| N3 | Medium | The bookings knowledge example lacks the 03 §5.3 limits: the 3-booking cap, the 30-minute expiry (`expired`), the row lock, the slot index and the `quote_price` add-on cap. | agent-builder, Rowan | Before the phase 1 migration |
| L-a | Low | No example covers the role guard (`private.guard_role()`) and the `private.role_changes` audit SQL. | agent-builder, Vera | Before the phase 1 migration |
| L-b | Low | 05 §3.4 differs from 03 §4 on the secret scan, and `sk_test_placeholder` in the payments example will trip it. Make the two docs agree and change the example. | Tessa, agent-builder | Before the first CI run |
| L-c | Low | `accept_job` should require `payment_secured_at`, and there should be a daily booking-creation cap. | Penny, Rowan | Phase 5 |
| L-d | Low | The job `ts` goes in a header, and the signature length is checked before `timingSafeEqual`. A job stuck in `queued` for more than 2 minutes becomes `error`. | Linus | Phase 4 |
| L-e | Low | Write down the 5 resume conditions in 04 §5: (1) the agent, task and checkpoint come from the server; (2) the old record moves paused, stalled or error to `superseded` with `onlyIfMatch`, and a second resume gets 409; (3) the runner re-checks its status before each step, with a heartbeat; (4) a resume counts toward the limits and is audited; (5) the checkpoint is treated as data. | Linus | Phase 4 |
| L-f | Low | The RPC error lookup uses `Object.hasOwn` or a `Map`, bad JSON returns 400, and the error codes match 03. | agent-builder | Before phase 3 |
| L-g | Low | The security-expert knowledge examples are stale. | agent-builder | Before the next security review |
| L-i | Low | The webhook 64 KB cap counts bytes from the stream, and every 413 is logged and alerted. | Nell, Penny | Phase 5 |
| L-j | Low | docs/06 §2 STRIDE gets a row for guessing an email code at `/verify`, and the §15 findings table gets an N1 row. | Vera | With the next docs/06 edit, before phase 0 ends |
| L-k | Low | docs/05 E6 and the code-field line say "6 to 10 digits, expect 10", the same as auth-flow §4.2. | Tessa | Before phase 2 |
| L-l | Low | `knowledge/supabase-auth-engineer/docs/smtp-and-email-templates.md` keeps the official "6-digit OTP" wording and adds a note that CleanConnect sets length 10 (6 to 10 allowed). | agent-builder | Before phase 2 |
| L-m | Low (operations) | Weekly check, and after any "password changed" complaint: look in the Auth logs for bursts of 403 `otp_expired` or 429 on `/verify` from one IP or against one email. Automate it when a paid plan or log drain exists. | Vera (check), Nell (log drain) | Before real users |

Gates for N2 and N3 come from the re-review. The gates for the L items are **proposed** by Vera from the phase each one touches; Lloyd and Argus confirm or change them.

---

## Open questions by phase (summary)

| Open item | Phase it blocks | Who answers |
|---|---|---|
| Google Cloud project owner and brand verification (spec Q9) | 0 | Lead |
| Roles: `host` reserved, `pro` by hand, host who is also a pro (spec Q1–Q3) | 1 | Lead |
| Price table values and fee rounding | 1 (seed), 5 | Marco, Penny, lead |
| Terms and privacy consent, minimum age (spec Q6) | 2 | Lead (legal) |
| ~~O4 Daily token budget~~ (closed by D13.1; the $50 limit is D10.4) | 4 | Decided |
| ~~O6 Deny `docs/06-security.md` to the console~~ (closed by D13.3) | 4 | Decided |
| Event allow-list, transitions and the `needs_cancel` path (ADR 0002) | 5 | Penny; Argus signs off |
| O7 Scheduled data jobs | 5 | Lead, per job |
| O5 Leaked-password protection (Pro only; mitigation decided, D10.5) | Pro upgrade | Lead |

Decided on 2026-12-08 and no longer open: SMTP before launch (D10.2), password minimum 12 (D10.5), TOTP for `super_admin` (D10.3, reversed by D14 on 2026-12-12), the console password (D8, removed by D15 on 2026-12-12, to be restored before `GITHUB_TOKEN` or payments), the $50 Anthropic limit (D10.4), the Stripe webhook design (D9). Maria's Spanish approval (D10.7) is a release gate in phase 2, not an open question.
