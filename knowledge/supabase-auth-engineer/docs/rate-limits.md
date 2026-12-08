# Auth rate limits

Sources (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/rate-limits , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/rate-limits.mdx
- Table partial: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/_partials/auth_rate_limits.mdx
- https://supabase.com/docs/guides/deployment/going-into-prod , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/deployment/going-into-prod.mdx

- Errors to expect: HTTP 429, `over_request_rate_limit`, `over_email_send_rate_limit`, `over_sms_send_rate_limit`. Show a "try again in a minute" message in EN and ES.
- Limits by what they count:
  - **Project-wide:** emails sent by Auth (built-in provider has a small hourly cap; configurable only with custom SMTP or a Send Email hook); SMS.
  - **Per IP address (token bucket, burst up to 30):** sign-ups and sign-ins (`/auth/v1/signup`, `/recover`, `/resend`, `/magiclink`, `/otp`, and `/user` as the docs table lists it, see the `GET /auth/v1/user` finding below), verification (`/verify`), token endpoint (`/token`: password, refresh, ID-token and PKCE grants), MFA, anonymous sign-ins.
  - **Per user (window between requests):** OTP/magic link, signup confirmation, password reset (default 60 seconds in the older going-into-prod table).
- The older going-into-prod table lists: verification 360/hour, token refresh 1800/hour (bursts to 30), OTPs 360/hour, per-user windows 60 s. The current table is a partial whose numbers are injected from a shared data file that was not available here: **treat the numbers as indicative and read the real values on the dashboard** (Auth > Rate Limits).
- With custom SMTP the email limit starts at **30 messages per hour** (raise it on the Rate Limits page). Before launch, plan for the 30 new users per hour ceiling.
- **IP forwarding** (so a server call counts against the end user's IP, via the `Sb-Forwarded-For` header) works **only with a secret API key**. CleanConnect has no secret key (D6), so every Auth call made from a Netlify Function counts against the function's egress IP. Keep sign-up, sign-in and reset in the **browser** (counted per user IP), and keep `getUser()` (`GET /auth/v1/user`) to super_admin actions; use `getClaims()` for ordinary requests. That keeps the function's shared egress IP away from the per-IP buckets whichever way the finding below goes.
- Gaps: the built-in SMTP hourly number and the current per-5-minute defaults are not in the fetched files.

## Is `GET /auth/v1/user` rate limited? (checked 2026-12-08)
Source read: the Supabase Auth server router, https://github.com/supabase/auth/blob/master/internal/api/api.go (raw: https://raw.githubusercontent.com/supabase/auth/master/internal/api/api.go, `master` branch, commit not recorded because the GitHub API was not reachable here), and the limiter definitions in https://raw.githubusercontent.com/supabase/auth/master/internal/api/apilimiter/apilimiter.go.
- **In the open-source Auth server, `GET /user` has no rate limiter.** The route is `r.With(api.requireAuthenticationAllowOAuthClient).Get("/", api.UserGet)`. The only limiter on the `/user` route group is `api.limitHandler(api.limiterOpts.User)`, attached to **`PUT /user`** (update user). The router has no global per-IP limiter either (its middleware is request id, logging, `X-Forwarded-For`, a 1 MB body cap and an optional timeout). `limiterOpts.User` is built from the OTP rate-limit setting (`GOTRUE_RATE_LIMIT_OTP`).
- The official docs table (partial `auth_rate_limits.mdx`) nevertheless lists `/auth/v1/user` in the per-IP "Sign-ups and sign-ins" row. The source shows that listing matches `PUT /user`, not `GET`.
- **Not verifiable from here:** limits added by Supabase's hosted gateway or CDN in front of Auth, which are not in the open-source repository. So: the Auth server itself does not limit `GET /user`; for the hosted platform, **treat it as limited** (the docs say so) and design as if it were.
- What CleanConnect does: keep `getUser()` to super_admin actions (a few calls per console session), use `getClaims()` elsewhere, and never call `PUT /user` (`updateUser`) from a function: the password reset runs in the browser. A 429 from either route becomes a 503 in the guard (fail closed), not a pass.
