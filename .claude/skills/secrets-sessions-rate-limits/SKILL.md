---
name: secrets-sessions-rate-limits
description: "Implement and review secrets handling, the Agent Console password gate and sessions, CSRF protection and rate limiting on Netlify Functions. Use for any auth, cookie, secret or rate-limit code."
---

# Secrets, sessions, CSRF, rate limits

## Secrets
- Store secrets only in Netlify env vars with the Functions scope. List them in `.env.example` (names only). `.env*` is git-ignored.
- CI scans the repo and `dist/` everywhere for secret **value shapes** and fails on a match: `sb_secret_`, `sk-ant-`, `github_pat_`, `ghp_`, `sk_live_`, `sk_test_`, `rk_live_`, `whsec_`, PEM blocks (`-----BEGIN ... PRIVATE KEY-----`) and JWT-like strings (`eyJ...\.eyJ...\.`). Use gitleaks plus a grep step.
- **No Supabase secret key (D6).** The bare name `SUPABASE_SECRET_KEY` fails CI **only outside** an allow-list of paths where it appears as a prohibition: `docs/**`, `.claude/**`, `knowledge/**`, `CLAUDE.md` and comments in `.env.example`. In code, config, `dist/` and everything else it fails. Value shapes have no allow-list.
- Rotation: create the new value → update the env var → redeploy → revoke the old value → note it in the audit log.

## Console password and session
- `CONSOLE_PASSWORD_HASH` = `scrypt$N$r$p$salt$hash`. Verify with `crypto.scrypt` and compare with `crypto.timingSafeEqual`.
- The gate is a second factor on top of a super_admin Supabase session (D8; docs/06 §11, §12).
- On success: cookie `__Host-cc_console=<base64url(payload)>.<HMAC-SHA256(CONSOLE_SESSION_SECRET)>`, payload `{sid, sub, iat, last, exp}`. Flags: `Secure; HttpOnly; SameSite=Strict; Path=/`, no `Domain` (the `__Host-` prefix requires `Path=/`).
- Limits: **30 min idle** (`last`) and **8 h absolute** (`exp`), both checked **on the server**, never by `Max-Age` alone. Re-sign the cookie with a new `last` on each request.
- On every console request verify the signature, both limits, that `sid` is not revoked, and that `payload.sub` equals the id from `getUser()` for the Bearer token (a mismatch is 401). Logout clears the cookie and records `sid` as revoked in Blobs.

## CSRF
- Bearer APIs are not CSRF-prone: read the token only from `Authorization: Bearer`, never from a cookie or query string, and send no permissive CORS headers.
- The console cookie gets all of: `SameSite=Strict`; `Origin` equal to the site URL on every POST (reject if missing); `Sec-Fetch-Site: same-origin` when present; and an `X-Console-CSRF` token bound to the session (HMAC of `"csrf." + sid`, returned at login, kept in page memory only).

## Rate limits (Free plan: 2 code-based rules)
- `config.rateLimit` on `/api/console/login` (e.g. 10 per 60 s per IP) and `/api/agent-chat`.
- Blobs counters (strong consistency) for the rest: login failures 5 per 15 min per IP → 15 min lockout; jobs 10/day; approvals 20/day; daily token budget.
- Return `429` with a `Retry-After` header.
