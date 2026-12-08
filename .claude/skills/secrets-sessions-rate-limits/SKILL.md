---
name: secrets-sessions-rate-limits
description: "Implement and review secrets handling, the Agent Console password gate and sessions, CSRF protection and rate limiting on Netlify Functions. Use for any auth, cookie, secret or rate-limit code."
---

# Secrets, sessions, CSRF, rate limits

## Secrets
- Store secrets only in Netlify env vars with the Functions scope. List them in `.env.example` (names only). `.env*` is git-ignored.
- CI fails if `dist/` or the repo contains `sb_secret_`, `sk-ant-`, `github_pat_`, `ghp_`, `sk_live_` or `whsec_` (gitleaks + a grep step).
- **No Supabase secret key (D6).** CI also fails if the name `SUPABASE_SECRET_KEY` or any `sb_secret_` value appears anywhere (code, config, `.env.example`, docs, `dist/`).
- Rotation: create the new value → update the env var → redeploy → revoke the old value → note it in the audit log.

## Console password and session
- `CONSOLE_PASSWORD_HASH` = `scrypt$N$r$p$salt$hash`. Verify with `crypto.scrypt` and compare with `crypto.timingSafeEqual`.
- On success: cookie `cc_console=<base64url(payload)>.<HMAC-SHA256(CONSOLE_SESSION_SECRET)>`, where the payload is `{sid, exp}`. Flags: `HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=28800`.
- Verify the signature and `exp` on every console request. Logout clears the cookie and records `sid` as revoked in Blobs.

## CSRF
- `SameSite=Strict` cookie, plus a double-submit token in the `X-Console-CSRF` header, plus `Origin` equal to the site URL for every POST.

## Rate limits (Free plan: 2 code-based rules)
- `config.rateLimit` on `/api/console/login` (e.g. 10 per 60 s per IP) and `/api/agent-chat`.
- Blobs counters (strong consistency) for the rest: login failures 5 per 15 min per IP → 15 min lockout; jobs 10/day; approvals 20/day; daily token budget.
- Return `429` with a `Retry-After` header.
