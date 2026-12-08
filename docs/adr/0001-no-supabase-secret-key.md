# ADR 0001: No Supabase secret key; Functions act as the caller

- **Status:** Accepted (decision D6, requested by the project lead on 2026-12-08). The Stripe webhook design (O2) is now decided by D9 and [ADR 0002](0002-stripe-webhook-verification.md); each scheduled data job (O7) is still open in [decisions.md](../decisions.md).
- **Date:** 2026-12-08
- **Author:** software-architect (Lloyd). Reviewed against [06-security.md](../06-security.md) (Argus).
- **Supersedes:** the clause in earlier docs that gave Netlify Functions a Supabase secret key (`SUPABASE_SECRET_KEY`), amending D1.

## Context

- CleanConnect runs as a static PWA plus Netlify Functions on the Free plan, with no other servers (D1, D3). Supabase (Free) is the database and auth.
- The first design gave Functions a Supabase **secret key**, which maps to a role that bypasses Row Level Security. Every trusted write (bookings, statuses, payouts) went through it.
- That key is the single most valuable secret in the system: whoever holds it can read and change every table, including addresses, access notes and roles. It would sit in the same Netlify environment as functions that call Claude with untrusted text, and the Agent Console can commit code to `main` (D2). One mistake in any function, or one leaked environment, would expose everything.
- Supabase's publishable key plus a user's access token already gives a function exactly the user's rights, enforced by Postgres. Supabase access tokens are ES256, so functions can verify them locally (`getClaims()`), and `getUser()` asks Auth directly when revocation matters (verified on a local stack, GoTrue v2.199).
- The project lead asked for no secret key anywhere.

## Decision

We will not create, store or use a Supabase secret key or the `service_role`, anywhere.

1. The browser **and** every Netlify Function use only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`.
2. A function builds a **new client per request** with the publishable key and the caller's `Authorization: Bearer <access_token>`, so its queries run as `authenticated` (that user) under RLS. No module-level client, no cached role.
3. The caller is verified with `getClaims()` for ordinary routes and `getUser()` for `super_admin` routes; the role is read fresh from `public.profiles` under RLS on every request (03 §5.2).
4. Writes the user may make run as the user under RLS. Writes the user may **not** make freely (money, status, trust columns) go through **one narrow `security definer` RPC per business action**: `revoke execute ... from public, anon`; `auth.uid()` and the role checked inside; `set search_path = ''`; schema-qualified names; reviewed against 06 §13.
5. Roles are granted only by the lead in the Supabase SQL editor. No API path changes a role.
6. Callers with no user (the Stripe webhook, scheduled functions) get their own narrow trust path in SQL, never a key.

## Consequences

**Good**
- A leaked Netlify environment, a prompt-injected agent function or a buggy handler can do no more in the database than the signed-in user could do from their own browser.
- Authorization lives in one place, Postgres (grants, RLS, RPCs), and is tested with pgTAP. Functions cannot "forget" a check that the database enforces.
- One fewer secret to rotate; the publishable key is public by design.

**Costs and how we handle them**
- **Prices via RPC.** Because a user's token works directly against PostgREST, a function is not a security boundary for data. Bookings have no insert or update grant for clients; they are created only by `public.create_booking(...)`, which computes `price_cents`, `booking_fee_cents` and `commission_cents` from `public.service_prices` in integer cents and reads the property size from the caller's own property row. The public quote uses the same SQL function (`public.quote_price`), so quote and charge cannot drift (03 §5.3).
- **Roles via SQL.** No admin screen can grant roles. The lead uses the SQL editor; a guard trigger refuses role changes made inside API requests, and changes are audited in `private.role_changes` (06 §3; SQL in 03 §2, built in phase 1). Self-service pro approval later needs a `super_admin`-only RPC (spec §2.3).
- **Stripe webhook.** It carries no user token. **Revised 2026-12-08: superseded by [ADR 0002](0002-stripe-webhook-verification.md) (D9).** The lead ruled that Stripe's signature is verified in a Netlify Function, not in SQL; the text below is kept as history. Original proposal (open item O2): the function passes the raw body and signature to `public.apply_stripe_event`, which verifies Stripe's signature in SQL with the secret from Vault (pgcrypto, 300 s skew, each event id once) and only moves a booking forward when the signed event matches it. Until the lead approves, payments stay off (option C).
- **Scheduled jobs.** The keep-alive calls `public.keepalive()`, which reads no table. Data jobs (reminders, the pre-visit Stripe hold) each need an HMAC-checked RPC and the lead's approval (O7). This is more SQL than a privileged key would need.
- **Auth calls stay in the browser.** Supabase's IP forwarding for server-side sign-in needs a secret key, so sign-up, log-in and reset run in the browser; Auth's per-IP limits then count the real user.
- **More `security definer` functions to review.** Each is a small privilege escalation by design. Mitigation: the 06 §13 checklist, a catch-all pgTAP test over `pg_proc`, and Argus's sign-off.
- **`getUser()` cost.** It is a network call to Auth on every `super_admin` request. Volume is tiny (one admin). The Auth source we read lists no rate limit for `GET /auth/v1/user`, but that is not yet verified against the deployed Auth version, so we **treat it as rate limited until verified** (06 §9.1): one call per `super_admin` request, never in a loop.
- **Admin reporting** (cross-user queries) cannot be done from a function. It is done by the lead in the SQL editor, or later through `super_admin`-only RPCs.

## Alternatives considered

| Option | Why not |
|---|---|
| **Keep the secret key in Functions only** (the old design) | One leaked env var or one buggy function exposes every table; functions that handle untrusted LLM text would share an environment with it. The lead ruled it out |
| **Secret key only for the Stripe webhook** (06 §14 option D) | Brings the RLS-bypassing key back for the most exposed public endpoint. Rejected by Argus |
| **Supabase Edge Functions** for privileged work | Another server runtime, against D1; the key would still exist, only elsewhere |
| **A custom Postgres role with a password** used by functions over a direct connection | A database password is a secret key by another name; it would also need connection pooling for short-lived functions |
| **Trust a price sent by the browser and re-check it in the function** | The browser can skip the function and call PostgREST directly with its own token; only grants plus an RPC stop that |

## Verification

- pgTAP: `authenticated` cannot insert into or update `bookings` (`42501`); `create_booking` refuses another user's property; `anon` cannot execute `create_booking`; the catch-all test finds no `security definer` function in `public` without `search_path=''` or with `anon` execute outside the named exceptions (`keepalive` is `security invoker`; `apply_stripe_event`, the HMAC-checked exception in ADR 0002).
- CI: the secret scan (03 §4) fails on secret value shapes (including `sb_secret_`) anywhere in the repo or `dist/`, and on the bare name `SUPABASE_SECRET_KEY` outside the paths that only forbid it.
- Function tests: the guard rejects missing, tampered and revoked tokens, and tokens with the wrong `aud`, `iss` or `role`, a non-UUID `sub` or `is_anonymous: true`; a failed profile query gives 503; a non-`super_admin` gets 403 from every console route.

## Revision notes

- 2026-12-08 (security review W4, wording only; the decision is unchanged): the `getUser()` rate-limit claim is softened to "treat as limited until verified"; the role guard trigger and the 03 §2 SQL are referenced; the secret-scan wording matches 03 §4.
