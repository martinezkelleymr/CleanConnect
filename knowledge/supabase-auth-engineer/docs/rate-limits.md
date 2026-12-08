# Auth rate limits

Sources (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/rate-limits , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/rate-limits.mdx
- Table partial: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/_partials/auth_rate_limits.mdx
- https://supabase.com/docs/guides/deployment/going-into-prod , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/deployment/going-into-prod.mdx

- Errors to expect: HTTP 429, `over_request_rate_limit`, `over_email_send_rate_limit`, `over_sms_send_rate_limit`. Show a "try again in a minute" message in EN and ES.
- Limits by what they count:
  - **Project-wide:** emails sent by Auth (built-in provider has a small hourly cap; configurable only with custom SMTP or a Send Email hook); SMS.
  - **Per IP address (token bucket, burst up to 30):** sign-ups and sign-ins (`/auth/v1/signup`, `/recover`, `/resend`, `/magiclink`, `/otp`, **`/user`**), verification (`/verify`), token endpoint (`/token`: password, refresh, ID-token and PKCE grants), MFA, anonymous sign-ins.
  - **Per user (window between requests):** OTP/magic link, signup confirmation, password reset (default 60 seconds in the older going-into-prod table).
- The older going-into-prod table lists: verification 360/hour, token refresh 1800/hour (bursts to 30), OTPs 360/hour, per-user windows 60 s. The current table is a partial whose numbers are injected from a shared data file that was not available here: **treat the numbers as indicative and read the real values on the dashboard** (Auth > Rate Limits).
- With custom SMTP the email limit starts at **30 messages per hour** (raise it on the Rate Limits page). Before launch, plan for the 30 new users per hour ceiling.
- **IP forwarding** (so a server call counts against the end user's IP, via the `Sb-Forwarded-For` header) works **only with a secret API key**. CleanConnect has no secret key (D6), so every Auth call made from a Netlify Function counts against the function's egress IP. Keep sign-up, sign-in and reset in the **browser** (counted per user IP), and keep `getUser()` (`/auth/v1/user` is in the per-IP sign-in bucket) to super_admin actions; use `getClaims()` for ordinary requests.
- Gaps: the built-in SMTP hourly number and the current per-5-minute defaults are not in the fetched files.
