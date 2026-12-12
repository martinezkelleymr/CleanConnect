# Supabase security for CleanConnect

Sources:
- https://supabase.com/docs/guides/api/securing-your-api
- https://supabase.com/docs/guides/database/postgres/row-level-security
- https://supabase.com/docs/guides/api/api-keys
- https://supabase.com/docs/guides/security/production-checklist
- https://supabase.com/docs/guides/storage/security/access-control
- Added 2026-12-08 for D9 and D10 (read by Vera and Argus; details in the two notes next to this one): `supabase-mfa-totp.md` and `supabase-management-api-token.md`; ADR 0002 (`docs/adr/0002-stripe-webhook-verification.md`) for the webhook.

Review checklist (each item comes from the pages above):
- [ ] Every table in an exposed schema has `enable row level security` and explicit policies for each operation it supports.
- [ ] Policies target roles (`to authenticated`) and use `(select auth.uid())`; columns used in policies are indexed.
- [ ] Authorization never reads `user_metadata` (user-editable). CleanConnect reads the role from `public.profiles.role` under RLS (see the CleanConnect rules below).
- [ ] Grants checked before RLS: unneeded privileges revoked from `anon`/`authenticated`.
- [ ] Views use `security_invoker = true`; `security definer` functions set `search_path = ''`. (The official pages put them in a non-exposed schema; CleanConnect's narrow RPCs must be callable, so they stay exposed with the extra controls below.)
- [ ] Browser **and functions** use only the **publishable** key. CleanConnect has no secret key (`sb_secret_...`, which bypasses RLS) and no `service_role` anywhere (D6): block any PR that introduces a Supabase secret-key variable, an `sb_secret_` value or `service_role` in code or config.
- [ ] Storage buckets private by default; `storage.objects` policies restrict by bucket and folder.
- [ ] Functions verify the caller from the Bearer token, never `getSession()`: `getClaims()` for ordinary requests, `auth.getUser(token)` for super_admin actions (it also catches revoked sessions).
- [ ] Production: SSL enforcement, network restrictions, MFA on the Supabase account, custom SMTP, CAPTCHA, Security Advisor clean.

## CleanConnect rules (decisions D6 and D7; review these on every auth, data or function change)
- Functions build a client per request: publishable key plus the caller's `Authorization: Bearer <access_token>`. Their reads and writes run as the user under RLS.
- Writes that RLS alone cannot express go through a narrow `security definer` RPC: `revoke execute ... from public, anon`; check `auth.uid()` and the role inside; `set search_path = ''`. **Trigger functions and private helpers (`booking_rules`, `provider_rules`, `assert_active_pro`; called only by definer code, no client execute) live in the non-exposed `private` schema; the first three are the auth ones:** `private.handle_new_user()` (the signup trigger), `private.guard_role()` (the `before update` guard that blocks a role change carrying a JWT) and `private.log_role_change()` (the `after update of role` trigger that writes `private.role_changes`). Everything callable through the API stays in `public` with the controls above.
- `public.profiles.role` is a single value (`user`, `pro`, `host`, `super_admin`), read by the user only for their own row, with no update grant on that column. Roles are granted only by the lead in the dashboard SQL editor, never through the API. Read the role fresh on each request; do not trust a role claim in the token.
- Only `super_admin` opens the Agents page, chats with agents or Approves. Every function verifies token and role on every request, and `super_admin` routes need only `aal1` (D14, 2026-12-12: no TOTP; D10.3 and its `403 mfa_required` are superseded and kept as the restore design in `supabase-mfa-totp.md`). Documented exceptions with no user token:
  - **The Stripe webhook is decided (D9, ADR 0002).** The signature is checked in the Netlify Function; the only database write is **`public.apply_stripe_event`, the one `anon`-executable HMAC exception**: it checks formats, a 60 s window, an HMAC under `STRIPE_DB_SECRET` from Vault (instead of `auth.uid()`), an allow-list, each event id once, and the booking's stored PaymentIntent id, currency and amount. It is named in the catch-all pgTAP test (with `keepalive`); any other `anon` exception needs Argus's sign-off and the lead's approval.
  - **Scheduled data jobs are still open (O7):** each needs one HMAC-checked RPC, approved by the lead job by job. Not built.
  - The scheduled keep-alive reads no table; signed background-job triggers run only after a full super_admin guard.
- The console gate is the `super_admin` Supabase sign-in at `aal1` (D14 removed `aal2`), the role read fresh and the `__Host-cc_console` cookie; there is **no console password** (D15, 2026-12-12), and `login` mints the cookie with no body, limited to 10 per 15 min per user and per IP. Before `GITHUB_TOKEN` is set or payments go live, the console password and TOTP come back (RG8). The cookie payload is `{ sid, sub, session_id, iat, last, exp }` and must match the verified token's `sub` and `session_id` on every request (`examples/01-console-session.mjs`).
- Behaviors verified locally on a Supabase stack (GoTrue v2.199): a tampered token gives `403 bad_jwt` from `/auth/v1/user`; an RLS-blocked PATCH returns `200` with `[]` (treat as 404/403); `anon` without a grant gets `401` / `42501`.
