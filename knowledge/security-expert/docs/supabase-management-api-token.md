# The Supabase Management API token (finding F20)

The lead may need a Management API token to set the D10.1 and D10.2 Auth settings (`PATCH /v1/projects/{ref}/config/auth`) or to read them back. This note is why that token is dangerous and how to handle it. Use the **dashboard first**: every D10.1 setting, the password rules, MFA and SMTP are dashboard fields.

Sources (read 2026-12-08):
- https://supabase.com/docs/reference/api/introduction ("All API requests require an access token to be included in the Authorization header"; token types)
- https://supabase.com/docs/reference/api/v1-update-auth-service-config (PATCH; needs `auth_config_write` and `project_admin_write`)
- https://supabase.com/docs/reference/api/v1-get-auth-service-config (GET; needs `auth_config_read`)
- https://supabase.com/docs/reference/api/v1-get-project-api-keys (`GET /v1/projects/{ref}/api-keys?reveal=true`; the permission that allows revealing secret keys is `api_gateway_keys_secret_read`)
- https://supabase.com/dashboard/account/tokens (where tokens are created and revoked)

## Why it matters
- The token is an **account-level** credential, stronger than anything we keep in Netlify. A classic (legacy) personal access token (`sbp_...`) has the rights of the whole user account.
- **`GET /v1/projects/{ref}/api-keys?reveal=true` returns the project's secret keys**, including the RLS-bypassing key that decision D6 keeps out of our system. So a leaked classic token undoes D6 in one request.
- The Management API allows 120 requests per minute per user per project per endpoint: not a concern for a one-time change.

## Rules
1. **Scoped (fine-grained) token, never classic.** Only the two projects (production and preview). Only `auth_config_read` and `auth_config_write`, plus `project_admin_write` only if the PATCH refuses without it. **No `api_gateway_keys_*` permission**, so the reveal call fails.
2. **Shortest expiry, at most one day.**
3. Created and used **only on the lead's own machine**. Never in the repo, an `.env*` file, `.env.example`, `netlify.toml`, Netlify env vars, CI, the Agent Console, a function, a chat, an issue or an agent session. The CI secret scan fails on the `sbp_` value shape.
4. Enter it without shell history: `read -rs SUPABASE_ACCESS_TOKEN && export SUPABASE_ACCESS_TOKEN`, run the commands, then `unset SUPABASE_ACCESS_TOKEN`. Put `smtp_pass` in a `chmod 600` temporary file and send it with `curl -d @file`, then delete the file.
5. **Read back after every PATCH** and compare: an out-of-range `mailer_otp_length` silently becomes 6, and `mailer_otp_exp = 0` becomes one day. Filter the GET output with `jq` to the keys being checked: the full response holds secrets (`smtp_pass`, the Google client secret, the CAPTCHA secret). Never paste it anywhere.
6. **Revoke it** on the account tokens page right after use, even though it would expire. Note the date in the weekly review.
7. If it may have leaked: revoke it, read the auth config back and compare, and rotate anything it could read.

## Review checks
- No `sbp_` value anywhere in the repo or `dist/` (value shapes have no allow-list; naming the bare prefix in docs is fine).
- The hand-off for any task that touches the Auth settings tells the lead to use the dashboard first, and lists the exact PATCH keys (values only, no secrets).
