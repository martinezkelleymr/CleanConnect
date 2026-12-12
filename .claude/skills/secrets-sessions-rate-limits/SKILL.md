---
name: secrets-sessions-rate-limits
description: "Implement and review secrets handling, the Agent Console password gate and sessions, CSRF protection and rate limiting on Netlify Functions. Use for any auth, cookie, secret or rate-limit code."
---

# Secrets, sessions, CSRF, rate limits

## Secrets
- Store secrets only in Netlify env vars with the Functions scope. List them in `.env.example` (names only). `.env*` is git-ignored.
- CI scans the repo and `dist/` everywhere for secret **value shapes** and fails on a match: `sb_secret_`, `sbp_` (a Supabase Management API token: account-level, see below), `sk-ant-`, `github_pat_`, `ghp_`, `sk_live_`, `sk_test_`, `rk_live_`, `whsec_`, PEM blocks (`-----BEGIN ... PRIVATE KEY-----`) and JWT-like strings (`eyJ...\.eyJ...\.`). Use gitleaks plus a grep step.
- **No Supabase secret key (D6).** The bare env-var names of the Supabase secret key and the service-role key (the scan's `NAME_RE`) fail CI **only outside** an allow-list of paths where it appears as a prohibition: `docs/**`, `.claude/**`, `knowledge/**`, `CLAUDE.md` and comments in `.env.example`. In code, config, `dist/` and everything else it fails. Value shapes have no allow-list.
- **Supabase Management API token (`sbp_...`, F20):** never in the repo, an `.env*` file, `netlify.toml`, Netlify env vars, CI, the console, a function or a chat. A classic token can read the project's API keys (`GET /v1/projects/{ref}/api-keys?reveal=true`), including the secret key D6 forbids, so it would undo D6. The lead uses the dashboard first; if a token is needed it is **scoped** (the two projects, `auth_config_read` and `auth_config_write`, no `api_gateway_keys_*`), lives at most one day, is entered without shell history and is **revoked after use**. Notes: `knowledge/security-expert/docs/supabase-management-api-token.md`.
- Rotation: create the new value → update the env var → redeploy → revoke the old value → note it in the audit log.

## Console password and session
- `CONSOLE_PASSWORD_HASH` = `scrypt$N$r$p$salt$hash`. Verify with `crypto.scrypt` and compare with `crypto.timingSafeEqual`.
- The gate is a second factor on top of a super_admin Supabase session at **`aal1` or higher** (D8; D14 superseded the D10.3 TOTP amendment; docs/04 §3, docs/06 §16). Login runs the whole guard first, so the password form is unreachable without a valid `super_admin` session. Password rules: at least 20 random characters, used nowhere else, 5 failures per 15 min per user and per IP, then a 15-minute lockout.
- **Gate order on every console request (D14):** kill switch (503) → `getUser()` (`aal1` is enough; 401) → role `super_admin` read fresh (403 `forbidden`) → console cookie bound to `sub` and `session_id` (401 `console_session_required`; the console password at `login`) → CSRF on every route, GET included, plus `Origin` (403 `csrf_failed`) → rate limits and budgets (429) → validation → work. No route returns `mfa_required`.
- On success: cookie `__Host-cc_console=<base64url(payload)>.<HMAC-SHA256(CONSOLE_COOKIE_SECRET)>`, payload **`{ sid, sub, session_id, iat, last, exp }`** (no `aal` field since D14). Flags: `Secure; HttpOnly; SameSite=Strict; Path=/`, no `Domain` (the `__Host-` prefix requires `Path=/`).
- **Binding:** `sub` and `session_id` are copied from the verified access token at login. On every request `sub` must equal the id from `getUser()` **and** `session_id` must equal the token's `session_id`. If the user signs in again (a new Supabase session) the old cookie no longer matches: revoke its `sid`, clear it and answer `401 console_session_required`; the user enters the console password again. Neither the cookie alone nor the Supabase session alone reaches Approve. The guard in `knowledge/supabase-auth-engineer/examples/02-function-guard.mjs` returns `session_id` for this.
- **Turning TOTP back on (D14):** the cookie gets its `aal: "aal2"` field back, checked at `login` and on every request (opt-in `aal2` option in `knowledge/security-expert/examples/01-console-session.mjs`), and after that deploy `CONSOLE_COOKIE_SECRET` is rotated so no cookie minted at `aal1` survives. Full order: D14 in docs/decisions.md.
- Limits: **30 min idle** (`last`) and **8 h absolute** (`exp`), both checked **on the server**, never by `Max-Age` alone. Re-sign the cookie with a new `last` on each request.
- On every console request also verify the signature, both limits and that `sid` is not revoked. Logout clears the cookie and records `sid` as revoked in Blobs.
- Console password failures: 5 per 15 min per user **and** per IP, then a 15-minute lockout; every success and failure is audited.

## CSRF
- Bearer APIs are not CSRF-prone: read the token only from `Authorization: Bearer`, never from a cookie or query string, and send no permissive CORS headers.
- The console cookie gets all of: `SameSite=Strict`; `Origin` equal to the site URL on every POST (reject if missing); `Sec-Fetch-Site: same-origin` when present; and an `X-Console-CSRF` token bound to the session (HMAC of `"csrf." + sid`, kept in page memory only).
- **`X-Console-CSRF` is required on every console route, GET included** (docs/06 W2-2, amending C4): same-origin code on any agent-editable page can call console GET routes with the `SameSite=Strict` cookie, so a cookie alone must never be enough. **Only the password `login` response returns the token**; no other route, GET or POST, may echo it. A missing or wrong header is `403 csrf_failed`.
- **Opener isolation:** `/console/*` and `/auth/*` (only those paths, never `/*`) send `Cross-Origin-Opener-Policy: same-origin`, so a popup opened from another page lands in a separate browsing context group. The console also refuses to start when `window.opener !== null`. Without these, a page can open the console in a popup and script it.

## Rate limits (Free plan: 2 code-based rules)
- The two rules are **rule 1 `/api/agent-chat` (10 per 60 s per IP + domain)** and **rule 2 the console router `/api/console/:action` (30 per 60 s per IP + domain)**. **No rule sits on `/api/console/login` alone** (docs/06 F10): login is one route among many under the router, and its failures are limited by the Blobs counter below.
- Blobs counters (strong consistency, keyed by the **verified** user id) for the rest: console login failures 5 per 15 min per user and per IP → 15 min lockout; chat 30 per hour; jobs 10/day; **approvals 5/day** (America/New_York day, `429 approvals_exhausted`; it was 20 before docs/06 F11); daily token budget (proposed 1,000,000 tokens, `429 token_budget_exhausted`).
- **Monthly budget flag:** the $50 Anthropic limit is enforced by Anthropic; when a Claude call hits it, the function sets `anthropic_blocked_until` (00:00 UTC on the 1st of next month) in the Blobs `budgets` store, audits once, and from then on chat and job starts return `429 budget_reached` **before** calling Claude. Approve, Reject and Revert keep working. The lead clears the flag with the Netlify CLI if the limit is raised early.
- Return `429` with a `Retry-After` header.
