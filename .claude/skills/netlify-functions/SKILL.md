---
name: netlify-functions
description: "Write and configure Netlify Functions for CleanConnect: synchronous (60 s), streaming (60 s/20 MB), background (15 min, 202) and scheduled functions. Use when adding or changing anything in netlify/functions/."
---

# Netlify Functions

## Types and limits
| Type | Limit | Config |
|---|---|---|
| Synchronous | 60 s, not configurable | `export const config = { path: "/api/x", method: "POST" }` |
| Streaming | 60 s, 20 MB response | Return `new Response(readableStream)` |
| Background | 15 min; the caller gets `202` at once | file name ends in `-background` **and** `export const config = { background: true }` (we set both; available on the Free plan) |
| Scheduled | cron | `config.schedule = "@daily"` (or a cron string) |

## Conventions
- One function per route, at `netlify/functions/<name>.ts`. Shared code goes in `netlify/functions/_lib/`.
- Order of work in every handler: **kill switch → auth → rate limit → validate input → do work → respond**. For console routes the auth step is (D15, D14): `getUser()` (**`aal1` is enough**; `aal`, `amr` and factors are not checked; 401 on a bad token) → role `super_admin` read fresh (403 `forbidden`; a query error is 503 `auth_unavailable`) → console cookie bound to `sub` and `session_id` (401 `console_session_required`; `login` mints it with no password and no body, D15) → CSRF and `Origin` (403 `csrf_failed`) (docs/03 §5.2, docs/04 §3). No route returns `mfa_required` (the code stays reserved). To turn TOTP back on, see D14 "Turning TOTP back on later" and `auth-roles-rls`.
- Read secrets with `Netlify.env.get("NAME")` or `process.env.NAME`, inside the handler. Never return them.
- Rate limits: the Free plan has **2 code-based `rateLimit` rules per project**: rule 1 on `/api/agent-chat` (10 per 60 s) and rule 2 on the console router `/api/console/:action` (30 per 60 s), both aggregated by IP + domain. **Do not put a rule on `/api/console/login` alone** (docs/06 F10). Everything else uses counters in Blobs (`rate-limits` store, strong consistency, keyed by the verified user id): console logins (cookie mints) 10 per 15 min per user and per IP (`429 rate_limited`), chat 30 per hour, jobs 10 per day, **approvals 5 per day** (`429 approvals_exhausted`).
- Console cookie: `__Host-cc_console` carries `{ sid, sub, session_id, iat, last, exp }`; every console handler checks that `sub` equals the `getUser()` id and `session_id` equals the token's (a mismatch is `401 console_session_required`). Details: skill `secrets-sessions-rate-limits`.
- Background jobs: the starter function writes `{status:"queued"}` to Blobs and triggers the background function with an HMAC-signed internal request. The background function writes progress with `consistency: "strong"` and stops cleanly before 15 min.
- Auth guard (`requireUser`): after the token check, verify the claims `aud`, `iss`, `role` (`authenticated`), a UUID `sub`, and `is_anonymous !== true`; any failure is `401 invalid_token`. Read the role from `public.profiles` under RLS: **any error from that query is `503 auth_unavailable`** (never "no role"); no row or the wrong role is `403 forbidden`.
- **Stripe webhook (decided: D9, `docs/adr/0002-stripe-webhook-verification.md`).** Two routes, `/api/stripe-webhook` (`STRIPE_WEBHOOK_SECRET`) and `/api/stripe-webhook-connect` (`STRIPE_CONNECT_WEBHOOK_SECRET`, `account.updated` only), each accepting only its own event types. In order: `POST` only → read the raw body as bytes and cap it at 64 KB **before any HMAC work** (`413 payload_too_large`) → `stripe.webhooks.constructEvent(raw, header, secret, 300)`, then also refuse `|now − t| > 300 s` (stripe-node lets future timestamps pass) → `400 invalid_signature` on any failure → **mode, failing closed:** `stripeMode(STRIPE_RESTRICTED_KEY, context.deploy.context)` accepts only `rk_live_` or `rk_test_`, allows a live key **only in the Production context** and throws otherwise (and on a `STRIPE_DB_SECRET` that is not 64 lowercase hex characters): `500 misconfigured` plus the alert `stripe_config_invalid` [A: Nell confirms `context.deploy.context`] → `livemode` must match that mode (else `200`, no database call) → type not on this route's allow-list: `200`, no database call → re-fetch the object with the read-only `STRIPE_RESTRICTED_KEY` → one `anon` call to `public.apply_stripe_event` (publishable key, typed fields, timestamp, HMAC under `STRIPE_DB_SECRET`, whose 64 hex characters are decoded to 32 bytes for the key) → **2xx only after it returns (commit)**. Dedupe is the database ledger, never an in-memory Set; nothing is marked seen before success. Errors: `CS401/CS408/CS422` → `500`; `CS409` (not ready yet) and transient errors → `503 retry_later`; a recorded mismatch → `200` with an alert. Also `200`, never 5xx: a PaymentIntent with no valid `metadata.booking_id` (log only, no RPC call), a dispute without a booking (alert `dispute_without_booking`) and an `event.account` that is not the retrieved account (alert `account_mismatch`). Alerts go through an injectable `raiseAlert` into the `audit` Blobs store and never change the answer. Worked, tested example: `knowledge/payments-engineer/examples/02-webhook.mjs`.
- Return JSON errors in the form `{ error: "code" }` with the right status (400/401/403/404/409/429/500).
- Test locally with `netlify dev`. Unit-test the handler logic by importing it directly.

Reference: `docs/03-architecture.md` §3 and `docs/04-agent-console.md` §5.
