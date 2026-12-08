# Supabase Auth: passwordless email, sessions, verifying users server-side

> **Scope note (D7):** CleanConnect signs users in with email + password and Continue with Google (PKCE), not passwordless email. Sign-in flows, `public.profiles`, roles and the function auth guard are owned by `supabase-auth-engineer`; read `knowledge/supabase-auth-engineer/` for them. This file is kept as reference for token verification and Auth rate limits. Rowan's part is the RLS policies and grants that use `profiles.role`.

Sources:
- https://supabase.com/docs/guides/auth/auth-email-passwordless
- https://supabase.com/docs/reference/javascript/auth-getuser
- https://supabase.com/docs/guides/deployment/going-into-prod (auth rate limits)

## Passwordless email (magic link or OTP)
- Both use `supabase.auth.signInWithOtp({ email, options: { shouldCreateUser, emailRedirectTo } })`. The **email template** decides link vs. code: add `{{ .Token }}` to both the "Magic link or OTP" and "Confirm sign up" templates to send a 6-digit code.
- Step 2 for OTP: `supabase.auth.verifyOtp({ email, token, type: 'email' })` returns a session (`access_token`, `refresh_token`, `expires_in: 3600`).
- If the user does not exist, sign-in creates them unless `shouldCreateUser: false`.
- Defaults: one request per **60 s** per user; links/codes expire after **1 hour**; avoid expiry > 86,400 s.
- Only the Site URL and configured **redirect URLs** are allowed as `emailRedirectTo` destinations.
- PKCE flow: the template links to `/auth/confirm?token_hash={{ .TokenHash }}&type=email`; that page calls `verifyOtp({ token_hash, type: 'email' })`.

## Verifying the user in a Netlify Function
- `supabase.auth.getUser(jwt)` sends the access token to the Auth server and returns the user only if the token is valid and the user still exists. Use it (or `getClaims()` with asymmetric JWT signing keys) on the server. **Do not trust `getSession()` on the server**: it reads storage and does not revalidate the token.
- Pattern: read `Authorization: Bearer <access_token>` from the request, call `getUser(token)`, reject with 401 on error. With D6 the function then builds a per-request client (publishable key + that same Bearer token) so its queries run as the user under RLS; there is no secret-key client.

## Production auth limits (default)
| Endpoint | Limit |
|---|---|
| emails via built-in SMTP (`/signup`, `/recover`, `/user`) | 2 emails/hour total: set up **custom SMTP** before launch |
| `/auth/v1/otp` | 360 OTPs/hour; 60 s between requests per user |
| `/auth/v1/verify` | 360/hour per IP (burst 30) |
| `/auth/v1/token` (refresh) | 1800/hour per IP (burst 30) |

- Custom SMTP default: 30 new users/hour (adjustable). CAPTCHA protection is available for sign-up/sign-in/reset.
- Email scanners can consume single-use links; consider an OTP code or an interstitial "Sign in" button page.
