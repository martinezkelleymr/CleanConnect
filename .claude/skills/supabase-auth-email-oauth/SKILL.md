---
name: supabase-auth-email-oauth
description: "Build CleanConnect sign-up, log-in, log-out, forgot/reset password and Continue with Google with supabase-js (PKCE and the /auth/callback exchange), plus the redirect allow-list, custom SMTP, email templates and the Free-plan password policy. Use for any sign-in or account-recovery flow, or any Supabase Auth dashboard setting."
---

# Supabase Auth: email + password and Google

Reference: `knowledge/supabase-auth-engineer/docs/` (every note links its source). Worked example: `knowledge/supabase-auth-engineer/examples/`.

## Client (browser only)
- `createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { flowType: 'pkce', detectSessionInUrl: false } })`. Nothing else: no secret key exists (D6).
- `detectSessionInUrl: false` because `/auth/callback` exchanges the code itself; both would use the single-use code twice.
- Keep the session in the default storage. Update the UI from `onAuthStateChange` (compare the user id: `SIGNED_IN` also fires on tab focus).
- Sign-up, log-in and reset run **in the browser**, so Auth's per-IP rate limits count the real user. Functions never call them (IP forwarding needs a secret key).

## Flows
- **Sign up:** `signUp({ email, password, options: { emailRedirectTo: <origin>/auth/callback, data: { locale } } })`. With confirmation on, `session` is null: show "check your email". Never put a role in `data`: it is user-editable and the trigger ignores it.
- **Log in:** `signInWithPassword`. One generic error ("email or password is wrong"), because the real error hides whether the account exists. Map `WeakPasswordError`, 429 and `over_*_rate_limit` to friendly EN/ES text.
- **Log out:** `signOut({ scope: 'local' })` for this device. The default scope is `global` and signs the user out everywhere. Clear app caches on `SIGNED_OUT`.
- **Forgot:** `resetPasswordForEmail(email, { redirectTo: <origin>/auth/callback })`. Always show "if that email has an account, we sent a link" (the API does not reveal it either).
- **Reset:** the callback returns `redirectType === 'recovery'` (and fires `PASSWORD_RECOVERY`): send the user to the new-password page, which requires a session, then `updateUser({ password })`. Optionally pass `current_password` or require reauthentication for changes made while logged in.
- **Google:** `signInWithOAuth({ provider: 'google', options: { redirectTo: <origin>/auth/callback } })`. Request no extra scopes or Google tokens.
- **`/auth/callback`:** read `code`, `exchangeCodeForSession(code)`, then go to a `next` that is **same-origin and starts with a single `/`** (open-redirect guard). On failure show a retry page. The code lasts 5 minutes, is single-use, and must be exchanged in the browser that started the flow.
- Same email through Google and a password lands on one user and one profile (automatic linking). Keep email confirmation on so nobody can pre-register someone else's address.

## Dashboard settings (the lead sets them; list them in the hand-off)
- **URL Configuration:** Site URL = production URL. Redirect allow-list: the exact production `/auth/callback`, `http://localhost:<port>/auth/callback`, and the deploy-preview pattern for this site only (not a wildcard of all of Netlify). Google's own allow-list takes only the **Supabase** callback URL.
- **Email provider:** confirm email **on**; minimum password length 8 or more and all four character classes. Leaked-password protection and session time-box/inactivity limits are **Pro only**, so do not promise them on Free. Add CAPTCHA (hCaptcha or Turnstile) on sign-up, sign-in and reset before launch.
- **Custom SMTP is required** (built-in mail reaches only team members): own sending domain with SPF, DKIM and DMARC, separate from marketing mail, link tracking off, and raise the 30 emails/hour cap that starts after setup.
- **Templates:** short, no promotions, EN and ES in one body (or `{{ if eq .Data.locale "es" }}`). For reset use a `token_hash` link to `/auth/callback` plus `verifyOtp`, or accept the same-browser limit of the default `{{ .ConfirmationURL }}`. Mail scanners can consume a one-click link.
- **Google provider:** OAuth client of type Web, the secret in the dashboard only, brand verification and a custom domain for the consent screen. Google's own pages were not readable here: re-check them before launch.

## Done when
Tests cover: sign-up creates a profile with role `user`, login errors are generic, callback rejects an off-site `next`, logout is local. EN and ES strings exist for every message.
