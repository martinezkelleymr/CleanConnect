# Decision Log

Decisions made by the project lead. Agents treat these as fixed. Changing one needs a new entry here, approved by the project lead.

| # | Date | Decision | Status |
|---|---|---|---|
| D1 | 2026-12-08 | CleanConnect is a **PWA on Netlify**: a static front end, plus **Netlify Functions** for the Claude and GitHub calls (and other server-side work such as pricing and payments). **No other servers.** Supabase (Free plan) is the database and auth: the browser uses only the project URL and publishable key, and RLS is on for every table. *Amended by D6: earlier docs gave Netlify Functions a Supabase secret key; D6 removes it, and Functions use the same publishable key as the browser.* | Accepted (amended by D6) |
| D2 | 2026-12-08 | **Approve commits straight to `main`.** In the Agent Console, clicking Approve makes one atomic commit to `main`, and Netlify's continuous deployment publishes it. There is no pull-request step, and `main` has no branch protection that requires PRs. | Accepted |
| D3 | 2026-12-08 | **Stay on the Netlify Free plan for now.** | Accepted |
| D4 | 2026-12-08 | **GitHub access uses a fine-grained personal access token**: this one repository only, **Contents: Read and write**, Metadata: Read, **no Workflows permission**, expiration ≤ 90 days. It is stored as `GITHUB_TOKEN`, a Netlify environment variable with the Functions scope. | Accepted |
| D5 | 2026-12-08 | The agent team is defined in [expert-roster.md](expert-roster.md). It is built as project subagents in `.claude/agents/` and project skills in `.claude/skills/`. The **orchestrator** runs experts in parallel, and experts hand work to each other **only through the orchestrator**. | Accepted |
| D6 | 2026-12-08 | **No Supabase secret key anywhere.** There is no `SUPABASE_SECRET_KEY` and no `service_role`: not in Netlify, the repo, CI or the browser. The browser **and** the Netlify Functions use only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. Each function builds a client per request with the publishable key plus the caller's `Authorization: Bearer <access_token>`, verifies the caller (`getClaims()` for ordinary requests, `getUser()` for `super_admin` actions) and reads the role fresh from `public.profiles` under RLS. Writes run as the user under RLS, or through narrow `security definer` RPCs (`revoke execute ... from public, anon`; `auth.uid()` and the role checked inside; `set search_path = ''`). Only trigger-only functions (the signup trigger, and the role guard and `role_changes` audit triggers) live in the non-exposed `private` schema, together with the `private.role_changes` audit table; every function a client may call lives in `public` under the RPC rules above. *Clarified 2026-12-08 (security review L5): this sentence first said "only the signup trigger function". The decision has not changed; the role guard and audit triggers that 06 §3 requires are trigger-only too (03 §2).* **Replaces the secret-key clause of D1.** See [ADR 0001](adr/0001-no-supabase-secret-key.md). | Accepted |
| D7 | 2026-12-08 | **Supabase Auth** for sign-in: email + password (sign up with email confirmation, log in, log out with an explicit scope, forgot with `resetPasswordForEmail`, reset with `updateUser`) and **Continue with Google** (`signInWithOAuth`, PKCE, through `/auth/callback`). Roles live in `public.profiles.role` (`user`, `pro`, `host`, `super_admin`; default `user`), created by an `after insert on auth.users` trigger calling `private.handle_new_user()`. Users read only their own row and can never change `role` (no update grant on that column). Roles are granted **only by the lead in the Supabase dashboard SQL editor**, never through the API. Only `super_admin` can open the Agents page, chat with agents or Approve. Every Netlify Function verifies the token and the role on every request; the only exceptions are the Stripe webhook, scheduled functions and HMAC-triggered background functions (03 §5.5). *How the webhook writes was open item O2; it is now decided by D9.* | Accepted |
| D8 | 2026-12-08 | **The Agent Console keeps its password gate as a second factor** on top of a `super_admin` Supabase session. Conditions (06 §16): console login itself requires a `super_admin` session checked with `getUser()`; the `__Host-cc_console` cookie (`Path=/`, 30 min idle, 8 h absolute) carries the user id and must match `getUser()` on every request; the console password is at least 20 random characters and used nowhere else. *Amended by D10.3: every `super_admin` also needs TOTP (`aal2`); the console password stays as a further gate on top.* | Accepted (amended by D10.3) |
| D9 | 2026-12-08 | **The Stripe webhook is verified in a Netlify Function** (lead decision 4). `stripe-webhook` caps the raw body at 64 KB, then runs `stripe.webhooks.constructEvent` on the raw body with `STRIPE_WEBHOOK_SECRET` (Netlify, Functions scope only) and a 300 s tolerance, and rejects with `400` before any parsing or database work. It re-fetches the object from Stripe with a read-only restricted key, then writes through one narrow `security definer` RPC, `public.apply_stripe_event`, executable by `anon` only. The RPC accepts minimal typed fields plus a timestamp and an HMAC-SHA256 under `STRIPE_DB_SECRET` (Netlify and Supabase Vault; not a Stripe secret). It checks the HMAC (|now − ts| ≤ 60 s), applies each event id once, accepts only allow-listed types, and matches amount and currency against the booking. The function answers 2xx only after commit. A second endpoint, `stripe-webhook-connect`, takes only `account.updated` with its own `STRIPE_CONNECT_WEBHOOK_SECRET`; both refuse a signature timestamp more than 300 s in the future (ADR 0002 §8). A Supabase Edge Function is rejected: it breaks D1, and its runtime is given RLS-bypassing keys by default, against D6. Verifying the signature in SQL (old option B) is replaced. See [ADR 0002](adr/0002-stripe-webhook-verification.md). | Accepted (design signed off by Argus, 06 §14.1; conditions met (round 3). SQL and code re-reviewed before payments go live) |
| D10 | 2026-12-08 | **Lead decisions on accounts and launch settings.** **D10.1** Email-code controls (finding N1) on **both** the production and the preview Supabase projects: `mailer_otp_length` = 10, `mailer_otp_exp` = 900 s, `rate_limit_verify` = 10 per 5 min per IP (verified 2026-12-08: Supabase refills at this rate but allows a fixed burst of 30 that cannot be changed; the 10-digit code is the main protection). Also `password_min_length` = 12 and `password_required_characters` = lower:upper:digit. Before applying, confirm each setting is supported in the official docs; set it in the dashboard, or with the Management API (`PATCH /v1/projects/{ref}/config/auth`, token held by the lead, never in the repo) where the dashboard does not show it; read it back with `GET`. **D10.2** A custom SMTP provider is configured **before launch**; the provider is chosen during implementation; the sending domain has SPF, DKIM and DMARC. **D10.3** Every `super_admin` must use **TOTP** (an authenticator app) in addition to the password: `super_admin` routes require `aal2`; an `aal1` session gets `403 mfa_required`; a `super_admin` with no verified factor cannot use the console; a lost authenticator is reset by the lead in SQL, never by the app. **Enrollment order (proposed default, lead may override):** Supabase lets an `aal1` session enroll the first factor, so a new admin enrolls and verifies TOTP *before* the lead grants `super_admin`, and the guard also requires a verified factor. **D10.4** Anthropic monthly spend limit: **$50**. **D10.5** Password minimum: **12 characters** (with the lower, upper and digit rule in 06 §5). **D10.6** Support address: **support@cleanconnect.com**, created and configured before launch, used in email templates, help and error copy. **D10.7** **Maria** personally reviews and approves every Spanish sign-in string before launch; this is a release gate. | Accepted |
| D11 | 2026-12-10 | **Booking requests without payment until payments go live** (finding: live requests showed "Expired"). One flag, `private.feature_flags.payments_enabled`, **off** by default and changed **only by the lead in the Supabase SQL editor** (no grant, no function, browser or console can change it; every change is audited in `private.feature_flag_changes`). **While off:** a request stays `requested` until a pro accepts it, the customer cancels it or its date passes; the 30-minute release of 03 §5.3 does not apply; the cap of open bookings is **10**, counting `requested` plus `accepted` with a future date (a started job never counts); `accept_job` does not need a payment. **While on (phase 5):** the 03 §5.3 rules apply (30-minute release; cap of **3** unpaid `requested`), and `accept_job` requires `payment_secured_at` (L-c) and re-runs the pro eligibility check including payout status (W4-2, ADR 0003 §5.2 step 6b). The numbers live in `private.booking_rules()`. Going live is the script in [booking-expiry.md](specs/booking-expiry.md) §7: it stops if any unpaid open work exists, closes every unpaid request and turns the flag on in one transaction, and only after phase 5 (including W4-2) is signed off. A missing flag row reads as **on**. Refines 03 §5.3; does not change D1 to D10. | Accepted |
| D12 | 2026-12-10 | **Provider model for launch: the customer picks a free pro; the lead assigns the rest** (ADR 0003 option (c), hybrid; settles M2 against the open pool). The customer chooses from pros that `list_available_pros` reports free and eligible for their own property and time, or chooses "Any available pro". The assigned pro accepts or declines. Unassigned or declined requests are re-picked by the customer or assigned by the lead in the SQL editor, where a trigger applies the same trust checks; the lead checks the stuck-request query daily. **No pro can assign themself (no open pool, finding T6).** Address and access notes come only from `get_job_access` inside the job window, with an audit row. Becoming a pro stays the lead's SQL (D7). Phase 5 payments use separate charges and transfers (ADR 0003 §8). See [ADR 0003](adr/0003-provider-model.md). Needs D11. | Accepted |
| D13 | 2026-12-10 | **Lead decisions on the Agent Console** (orchestrator defaults the lead did not object to, plus one deferral). **D13.1** Daily Claude budget (closes O4): **150 cents of estimated spend** per America/New_York day (from `usage` × the price table, integer cents; 31 × $1.50 stays under the $50 of D10.4), with **1,000,000 tokens a day** as a backstop. **D13.2** With no `ANTHROPIC_API_KEY` set, the console still opens **read-only**: listing agents and reading past proposals work; chat, jobs and Approve are disabled behind the generic read-only banner ([pro-flows.md](specs/pro-flows.md) §9). **D13.3** `docs/06-security.md` is **always denied** to the console (closes O6; Argus PP8), on top of the existing deny list. **D13.4** **No TOTP freshness check for now** (Argus #6, deferred): the guard keeps D10.3 (`aal2`, `totp` in `amr`, a verified factor) and adds no maximum age for the `totp` entry. If it is built later, it uses the `timestamp` of the newest `totp` entry in `amr`, never `amr[0]` (06 §19). | Accepted |

## Consequences

### D2: Approve commits straight to `main`
- The human Approve click is the **only** review gate, so the console's safeguards are mandatory, not optional:
  - The server-side path allow/deny list, checked when a proposal is saved and again at commit.
  - The stale-base check: reject a commit if a target file changed on `main` since the proposal was made.
  - Idempotent approvals: a proposal can be committed only once.
  - The audit log, the `super_admin` gate (D7, D8) and the three-layer kill switch (provider revoke, Blobs flag, `CONSOLE_ENABLED` + redeploy; 04 §3.5).
  - At most 5 approvals a day.
- Before a proposal is shown for approval, the `qa-engineer` and `security-expert` agents must have reviewed it (see the Definition of Done in `.claude/skills/definition-of-done`).
- **Rollback** is a new "revert" commit made through the same Approve flow, or Netlify's instant rollback to an earlier deploy.

### D3: Netlify Free plan
- **Background functions are available on credit-based plans, including Free**, with the 15-minute limit [1]. Long agent jobs can run as designed.
- **Code-based rate-limit rules: 2 per project on Free** [2]. Rule 1: `/api/agent-chat` at 10 requests per 60 s. Rule 2: the console router `/api/console/:action` at 30 per 60 s (06 §9.2). All other limits (password failures, job starts, 5 approvals a day, the daily token budget, the public quote route) use counters in Netlify Blobs with strong consistency.
- **The Free plan is 300 credits a month, with a hard limit. When the credits run out, the site pauses** until the next cycle. Reports put this at roughly 20 production deploys, or ~15 GB of bandwidth [3][4]. Production deploys therefore cost real budget:
  - **Batch** agent changes, so one approval holds a whole feature, not one file.
  - Add a Netlify **`ignore` build command** in the exclusion form, which skips builds when only files that do not ship changed (`docs/`, `knowledge/`, `.claude/`, `CLAUDE.md`, `README.md`, `.env.example`, `tests/`, `supabase/`). The exact command is in [03 §3](03-architecture.md#deploys); an include-list would silently skip root `*.html` and config changes.
  - The console shows a **monthly deploy counter**, warns at 15 deploys, and blocks at 18 deploys unless the human overrides.
  - Watch credit usage in the Netlify UI. If the site is paused or close to the limit, upgrading is the human's decision.
- Observability keeps 1 day of history on Free [4]. The console's own audit log (in Blobs) is the durable record.

### D4: Fine-grained PAT
- Without the Workflows permission, GitHub itself rejects any change under `.github/workflows/` [5]. This is a second layer on top of the deny list.
- Renew the token before it expires. The console shows the expiry date (read from the `github-authentication-token-expiration` response header, when GitHub sends it) and warns 14 days ahead.
- If the token leaks: revoke it in GitHub settings, create a new one, update the Netlify env var, and check the audit log.

### D6: No Supabase secret key
- A leaked function environment can no longer read or change every table; the worst it holds is third-party secrets (Stripe, Anthropic, GitHub), which are rotated per the release-and-incident skill.
- Money, status and trust columns (`price_cents`, `status`, `rating`, `background_check_status`, `stripe_account_id`, `role`) have no client write grant. Bookings are created only by `public.create_booking(...)`, which computes the price from `public.service_prices` in integer cents (03 §5.3).
- Callers with no user token need their own trust path: the Stripe webhook (D9, [ADR 0002](adr/0002-stripe-webhook-verification.md)), the scheduled keep-alive (`public.keepalive()`, reads no table), and later data jobs (one HMAC-checked RPC per job, each approved by the lead).
- Supabase's "forward the real user IP" for Auth calls needs a secret key, so sign-up, log-in and reset run in the browser, never in a function.
- Any document, skill or tool that mentions `SUPABASE_SECRET_KEY` or `service_role` as something to use is wrong. The CI secret scan (03 §4) fails on secret value shapes anywhere (`sb_secret_`, `sk-ant-`, `github_pat_`, `ghp_`, Stripe `sk_`/`rk_`/`whsec_`, PEM keys, JWT-like strings), and on the bare name `SUPABASE_SECRET_KEY` outside the paths that only forbid it (`docs/**`, `.claude/**`, `knowledge/**`, `CLAUDE.md`, `.env.example` comments).

### D7: Supabase Auth
- Custom SMTP is required before real users (D10.2): the built-in sender mails only project team members.
- The production project's redirect allow-list is exactly `https://<prod>/auth/callback` and `https://<prod>/auth/reset`: no wildcards, no previews, no `localhost`, no query strings (`next` stays in `sessionStorage`). Deploy previews and local development use a separate Supabase Free project, and each Netlify context's CSP `connect-src` names only its own project (03 §2–§3, 06 §4).
- The role in the UI is cosmetic; functions and RPCs re-check it on every request.

### D8: Console second factor
- The console cookie is what gives the admin an idle and absolute session limit, which the Free plan cannot set on Supabase sessions.
- Console secrets are set in the Production context only, so deploy previews have no console.
- With D10.3 the order on every console route is: kill switch → `getUser()` → role `super_admin` → `aal2` (else `403 mfa_required`) → console cookie → CSRF (03 §5.2).

### D9: Stripe webhook
- `STRIPE_WEBHOOK_SECRET` is no longer stored in Vault. New names: `STRIPE_DB_SECRET` (Netlify and Vault), `STRIPE_RESTRICTED_KEY` and `STRIPE_CONNECT_WEBHOOK_SECRET` (Netlify), all Functions scope (03 §3).
- `apply_stripe_event` joins `keepalive` and `quote_price` on the named `anon` exception list of the 06 §13 catch-all test.
- The webhook never calls a Stripe write API. A secured payment for an `expired` or `cancelled` booking is recorded as `needs_cancel`; it is released by the customer's cancel path (`release_hold` under the user's token), never by the webhook (ADR 0002 §8.4).

### D10: Launch settings
- D10.1, D10.2, D10.5 and D10.6 are phase 0 tasks for the lead (07). D10.3 changes the function guard (03 §5.2) and the console gate (07 phase 4). D10.7 is a phase 2 exit gate.
- Without leaked-password protection on Free (O5), D10.5 plus the 06 §5 composition rule is the mitigation.

### D11: Requests without payment
- Built as `supabase/migrations/20261210100300_booking_expiry.sql`; `accept_job` step 6b is in `20261210100400_provider_model.sql`. The flag stays off until phase 5, including W4-2, is signed off; flipping it earlier brings the "Expired" bug back.
- The cap bounds how many requests a user holds open, not how fast they create and cancel them (no Blobs limit sits in front of `create_booking`). A database counter, if Argus wants one, is a later migration.

### D12: Provider model
- The lead covers "Any available pro" and requests pending more than 12 hours with the ADR 0003 §6.2 query, daily, until push or a later ADR changes it.
- Twelve `security definer` functions to review against 06 §13; the named `anon` list does not grow.
- Phase 5 charges never name a pro: a PaymentIntent has no `transfer_data`, `on_behalf_of` or `application_fee_amount`, and the pro is paid by a transfer after capture (ADR 0003 §8).

### D13: Agent Console
- Linus builds the 150-cent daily counter and the token backstop in the `budgets` Blobs store, checked before each Claude call (06 K4); `429 token_budget_exhausted` when either is reached.
- Linus and `agent-builder` add `docs/06-security.md` to the console deny list, with a path test (06 PP8).
- The TOTP freshness check stays a known residual risk: a stolen `aal2` session can approve until the console cookie's 8-hour absolute limit (D8). Revisit before more than one `super_admin` exists or if the audit log shows an unexpected approval.

## Open items for the project lead

These are proposals, not decisions. Agents must not build them as if decided.

| # | Item | Proposed by | Blocks |
|---|---|---|---|
| O4 | **Daily token budget** (proposed 1,000,000 tokens). Argus recommends a daily cap of **150 cents of estimated spend** (31 × $1.50 stays under $50) with 1,000,000 tokens/day as a backstop; token-only alternative about 250,000/day (06 §12, F21). The $50 monthly limit is decided (D10.4); 5 approvals a day is already in D2 | Argus (06 §12) | Console go-live |
| O5 | **Leaked-password protection** is Pro plan only. Turn it on when Supabase moves to Pro (already required before real payments). Mitigation until then is decided: D10.5 (12 characters) with the 06 §5 composition rule | Argus (06 §5) | Nothing now; part of the Pro upgrade |
| O6 | Add `docs/06-security.md` to the console deny list | Argus (06 §12) | Nothing |
| O7 | Scheduled **data** jobs (reminders, nightly sync, the pre-visit Stripe hold): approve each one, with its own HMAC-checked RPC and `JOB_DB_SECRET`. Proposed: use the same 60 s window and typed-field HMAC as D9 | Argus (06 §11.3) | Payments (the pre-visit hold) |

### Closed items

| # | Item | Closed by |
|---|---|---|
| O1 | TOTP MFA for `super_admin` | D10.3: required, not just recommended (2026-12-08) |
| O2 | Stripe webhook option B (signature verified in SQL) | Replaced by D9 and [ADR 0002](adr/0002-stripe-webhook-verification.md) (2026-12-08) |
| O3 | Custom SMTP provider and sending domain | D10.2: required before launch; provider chosen during implementation (2026-12-08) |
| O4 (part) | Anthropic monthly limit | D10.4: $50 (2026-12-08). The daily token budget stays open above |
| O5 (part) | Mitigation on Free | D10.5. Turning the protection on at Pro stays open above |

## Sources
1. Netlify — Background Functions (availability): https://docs.netlify.com/build/functions/background-functions/
2. Netlify — Rate limiting (rules per plan): https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/
3. Netlify — Credit-based pricing plans: https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/
4. Netlify Free plan limits, 2026 (third-party summaries): https://netli.fyi/blog/netlify-free-plan-limits-2026 and https://strictthemes.com/guides/netlify-pricing/
5. GitHub — Permissions required for fine-grained PATs: https://docs.github.com/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
