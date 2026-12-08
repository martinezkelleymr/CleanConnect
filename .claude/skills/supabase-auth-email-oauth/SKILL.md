---
name: supabase-auth-email-oauth
description: "Build CleanConnect sign-up, log-in, log-out, forgot/reset password and Continue with Google with supabase-js (PKCE and the /auth/callback exchange), plus the redirect allow-list, custom SMTP, email templates and the Free-plan password policy. Use for any sign-in or account-recovery flow, or any Supabase Auth dashboard setting."
---

# Supabase Auth: email + password and Google

Reference: `knowledge/supabase-auth-engineer/docs/` (every note links its source). Worked example: `knowledge/supabase-auth-engineer/examples/`.

## Client (browser only)
- `createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { flowType: 'pkce', detectSessionInUrl: false } })`. Nothing else: no secret key exists (D6).
- `detectSessionInUrl: false` because `/auth/callback` and `/auth/reset` exchange the code themselves; both would use the single-use code twice.
- Keep the session in the default storage. Update the UI from `onAuthStateChange` (compare the user id: `SIGNED_IN` also fires on tab focus).
- Sign-up, log-in and reset run **in the browser**, so Auth's per-IP rate limits count the real user. Functions never call them (IP forwarding needs a secret key).

## Flows
- **Sign-up code:** the email code is allowed **only** for sign-up confirmation (`verifyOtp` with type `signup`), never for reset, magic link or email change. The code screen must accept **6 to 10 digits** (never hard-code 6: the Auth OTP length is one setting for every email code, allowed 6 to 10, and we set 10); test 6, 8 and 10. The server still accepts a recovery code at `/verify` even though no template shows it, so the controls are the length, lifetime and `/verify` limit below (docs/06 §6, finding N1).
- **Sign up:** `signUp({ email, password, options: { emailRedirectTo: <origin>/auth/callback, data: { locale } } })`. With confirmation on, `session` is null: show "check your email". Never put a role in `data`: it is user-editable and the trigger ignores it.
- **Log in:** `signInWithPassword`. One generic error ("email or password is wrong"), because the real error hides whether the account exists. Map `WeakPasswordError`, 429 and `over_*_rate_limit` to friendly EN/ES text.
- **Log out:** `signOut({ scope: 'local' })` for this device. The default scope is `global` and signs the user out everywhere. Clear app caches on `SIGNED_OUT`.
- **Forgot:** `resetPasswordForEmail(email, { redirectTo: <origin>/auth/reset })` (Turnstile first). Always show "if that email has an account, we sent a link" (the API does not reveal it either).
- **Reset:** the link lands on `/auth/reset`, a recovery-only page (`Referrer-Policy: no-referrer`, no third-party scripts except Turnstile). It runs `exchangeCodeForSession`, removes `?code=` with `history.replaceState`, asks for the new password, calls `updateUser({ password })`, then `signOut({ scope: 'others' })`. Reset is a PKCE **link only, never a typed code**. Turn on "secure password change" and "require current password" for changes made while logged in.
- **Google:** `signInWithOAuth({ provider: 'google', options: { redirectTo: <origin>/auth/callback } })`. Request no extra scopes or Google tokens.
- **`/auth/callback`:** handles **only** email confirmation and Google OAuth (never recovery). Read `code`, `exchangeCodeForSession(code)`, then go to a `next` that is **same-origin and starts with a single `/`** (open-redirect guard). On failure show a retry page. The code lasts 5 minutes, is single-use, and must be exchanged in the browser that started the flow.
- Same email through Google and a password lands on one user and one profile (automatic linking). Keep email confirmation on so nobody can pre-register someone else's address.

## Dashboard settings (the lead sets them; list them in the hand-off)
- **URL Configuration:** Site URL = production URL. Redirect allow-list on the **production** project = exactly `https://<prod>/auth/callback` and `https://<prod>/auth/reset`. No wildcard, no deploy-preview URL and no localhost: any URL someone else can publish on is an account-takeover path with PKCE reset (docs/06 §4, finding F1). Previews and localhost use a **separate preview Supabase project** with its own keys. Google's own allow-list takes only the **Supabase** callback URL.
- **Email provider:** confirm email **on**; password policy (docs/06 §5) = **12+ characters with lowercase, uppercase and a digit**, secure password change on, current password required. Leaked-password protection and session time-box/inactivity limits are **Pro only**, so do not promise them on Free. Add CAPTCHA (Turnstile) on sign-up, sign-in, **resend and recover** before launch. Turn on the "password changed" and "identity linked" notification emails.
- **Email code launch requirements (docs/06 §6, N1):** the server accepts any emailed code at `POST /auth/v1/verify` (recovery, signup, magic link, PKCE-flow tokens) with no CAPTCHA and no attempt counter, whether or not a template shows it. So set all three: **Email OTP length = 10** (Management API `mailer_otp_length`, allowed 6 to 10, one value for every email code), **Email OTP expiry ≤ 900 s** (`mailer_otp_exp`), **`/verify` rate limit ≤ 10 per 5 min per IP** (`rate_limit_verify`). Read from the supabase/auth source and the Management API schema; whether the dashboard shows the first and last as form fields is **not verified** (otherwise the lead uses `PATCH /v1/projects/$REF/config/auth`). Reset stays a link: removing the code from the email is not a control.
- **Custom SMTP is required** (built-in mail reaches only team members): own sending domain with SPF, DKIM and DMARC, separate from marketing mail, link tracking off, and raise the 30 emails/hour cap that starts after setup.
- **Templates:** short, no promotions, EN and ES in one body (or `{{ if eq .Data.locale "es" }}`). For reset use the default `{{ .ConfirmationURL }}` PKCE link to `/auth/reset` (same-browser limit; the page says so and offers "Send a new link"), never a code. Only the sign-up template may show `{{ .Token }}` (it will be 10 digits; design the email and the code field for that). Mail scanners can consume a one-click link.
- **Google provider:** OAuth client of type Web, the secret in the dashboard only, brand verification and a custom domain for the consent screen. Google's own pages were not readable here: re-check them before launch.

## Done when
Tests cover: the code field accepts 6 to 10 digits (tested at 6, 8 and 10) and rejects fewer than 6 or more than 10, sign-up creates a profile with role `user`, login errors are generic, callback rejects an off-site `next`, `/auth/callback` never handles recovery, reset signs out other sessions, logout is local. EN and ES strings exist for every message.
