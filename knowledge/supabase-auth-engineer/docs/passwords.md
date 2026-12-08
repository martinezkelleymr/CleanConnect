# Password auth and password security

Sources (fetched 2026-12-08 from the `master` branch of the Supabase docs source):
- https://supabase.com/docs/guides/auth/passwords , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/passwords.mdx
- https://supabase.com/docs/guides/auth/password-security , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/password-security.mdx

## Email + password flows
- Email auth is on by default. On hosted projects **email confirmation is on by default** (a user must confirm before signing in).
- `signUp({ email, password, options: { emailRedirectTo } })`: with confirmation on, the result has a `user` and a **null `session`**. `emailRedirectTo` must be in the redirect allow-list; if omitted the user lands on the Site URL.
- `signInWithPassword({ email, password })`: the error does **not** tell whether the account is missing, the password is wrong, or the account is social-only. Show one generic message.
- Reset is two steps: `resetPasswordForEmail(email, { redirectTo })` sends the link, then, once the user has a session (the `PASSWORD_RECOVERY` event fires), `updateUser({ password })`. The change-password page must be reachable only with a session.
- `resetPasswordForEmail` does **not** reveal whether the email has an account (no email is sent, no error is returned). Show the same "if that email exists, we sent a link" message every time.
- `updateUser({ password, current_password })` verifies the current password first (supabase-js 2.102.0+). Optional hardening settings: "Require current password when updating" and "Require reauthentication" (`reauthenticate()` sends a nonce; pass `nonce` to `updateUser`). Without reauthentication, only a session created in the last 24 hours may change the password.
- Passwords are stored as **bcrypt** hashes in `auth.users.encrypted_password`.

## Password policy (Auth settings, Providers page)
- Set a minimum length (anything under 8 is not recommended) and required character classes (digits, lower, upper, symbols; the strongest option is all four).
- **Leaked-password protection** (HaveIBeenPwned) is **Pro plan and above**. It is not available on the Free plan.
- Existing users keep signing in with an old weak password, but `signInWithPassword` returns a `WeakPasswordError` explaining why. New passwords and password changes must meet the policy.

## Gaps
- The exact default minimum length is not stated on these pages; read it on the dashboard Providers page.
