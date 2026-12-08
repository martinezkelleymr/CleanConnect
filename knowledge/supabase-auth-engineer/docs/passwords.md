# Password auth and password security

Sources (fetched 2026-12-08 from the `master` branch of the Supabase docs source):
- https://supabase.com/docs/guides/auth/passwords , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/passwords.mdx
- https://supabase.com/docs/guides/auth/password-security , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/password-security.mdx
- Management API schema (field names, minimum, maximum, the exact enum): https://supabase.com/docs/reference/api/v1-update-auth-service-config
- Dashboard form: https://raw.githubusercontent.com/supabase/supabase/master/apps/studio/components/interfaces/Auth/AuthProvidersFormValidation.tsx
- Verified 2026-12-08 by `supabase-auth-engineer` (docs, OpenAPI schema and Studio source; the live Dashboard was not opened).

## Email + password flows
- Email auth is on by default. On hosted projects **email confirmation is on by default** (a user must confirm before signing in).
- `signUp({ email, password, options: { emailRedirectTo } })`: with confirmation on, the result has a `user` and a **null `session`**. `emailRedirectTo` must be in the redirect allow-list; if omitted the user lands on the Site URL.
- `signInWithPassword({ email, password })`: the error does **not** tell whether the account is missing, the password is wrong, or the account is social-only. Show one generic message.
- Reset is two steps: `resetPasswordForEmail(email, { redirectTo })` sends the link, then, once the user has a session (the `PASSWORD_RECOVERY` event fires), `updateUser({ password })`. The change-password page must be reachable only with a session.
- `resetPasswordForEmail` does **not** reveal whether the email has an account (no email is sent, no error is returned). Show the same "if that email exists, we sent a link" message every time.
- `updateUser({ password, current_password })` verifies the current password first (supabase-js 2.102.0+). Optional hardening settings: "Require current password when updating" and "Require reauthentication" (`reauthenticate()` sends a nonce; pass `nonce` to `updateUser`). Without reauthentication, only a session created in the last 24 hours may change the password.
- Passwords are stored as **bcrypt** hashes in `auth.users.encrypted_password`.

## Password policy (Auth settings; CleanConnect: decisions D10.1 and D10.5)
**CleanConnect sets a 12-character minimum with lowercase + uppercase + digit** (lead decision 2026-12-08). Supabase's own docs text "anything under 8 is not recommended" is the vendor's floor, not our setting.

- **`password_min_length`** (Management API): integer, nullable, minimum **6**, maximum 32767. **12 is allowed.** Dashboard: Authentication > Sign In / Providers > Email provider sheet, "Minimum password length" (characters).
- **`password_required_characters`** (string enum; a colon separates the classes and **each class must appear at least once**). The exact values:
  - letters + digits: `abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ:0123456789`
  - **lowercase + uppercase + digit (ours):** `abcdefghijklmnopqrstuvwxyz:ABCDEFGHIJKLMNOPQRSTUVWXYZ:0123456789`
  - lower + upper + digit + symbols: the string above followed by `:!@#$%^&*()_+-=[]{};'\:"|<>?,./` and the backtick and tilde
  - `""` or `null`: no requirement
  Dashboard: the same sheet, select "Password requirements" ("Letters and digits", "Lowercase, uppercase letters and digits", "Lowercase, uppercase letters, digits and symbols (recommended)"). Quote (Studio form): "Passwords that do not have at least one of each will be rejected as weak." Use the enum value verbatim: a value outside the list is rejected.
- Applies to **new passwords and password changes**. Existing users keep signing in with an old weak password, but `signInWithPassword` returns a `WeakPasswordError` (map it to EN and ES text).
- **Leaked-password protection** (`password_hibp_enabled`, HaveIBeenPwned) is **Pro plan and above**; the Dashboard greys it out on Free. Quote: "Leaked password protection is available on the Pro Plan and above." On Free the mitigation is the 12-character minimum plus the composition rule (D10.1, docs/06 §5).
- The client-side strength meter and the error text must say "12 characters, with a lowercase letter, an uppercase letter and a digit" in EN and ES, so the user never meets the server rule first.
- A PATCH to these fields is partial; read the config back with `GET /v1/projects/{ref}/config/auth` and compare. Do not paste the GET response anywhere: it can carry secret fields.

## Gaps
- The exact default minimum length is not stated on the docs pages; we set it explicitly, so the default does not matter.
