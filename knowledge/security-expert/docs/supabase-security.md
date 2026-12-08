# Supabase security for CleanConnect

Sources:
- https://supabase.com/docs/guides/api/securing-your-api
- https://supabase.com/docs/guides/database/postgres/row-level-security
- https://supabase.com/docs/guides/api/api-keys
- https://supabase.com/docs/guides/security/production-checklist
- https://supabase.com/docs/guides/storage/security/access-control

Review checklist (each item comes from the pages above):
- [ ] Every table in an exposed schema has `enable row level security` and explicit policies for each operation it supports.
- [ ] Policies target roles (`to authenticated`) and use `(select auth.uid())`; columns used in policies are indexed.
- [ ] Authorization never reads `user_metadata` (user-editable). CleanConnect reads the role from `public.profiles.role` under RLS (see the CleanConnect rules below).
- [ ] Grants checked before RLS: unneeded privileges revoked from `anon`/`authenticated`.
- [ ] Views use `security_invoker = true`; `security definer` functions set `search_path = ''`. (The official pages put them in a non-exposed schema; CleanConnect's narrow RPCs must be callable, so they stay exposed with the extra controls below.)
- [ ] Browser **and functions** use only the **publishable** key. CleanConnect has no secret key (`sb_secret_...`, which bypasses RLS) and no `service_role` anywhere (D6): block any PR that introduces `SUPABASE_SECRET_KEY`, an `sb_secret_` value or `service_role` in code or config.
- [ ] Storage buckets private by default; `storage.objects` policies restrict by bucket and folder.
- [ ] Functions verify the caller from the Bearer token, never `getSession()`: `getClaims()` for ordinary requests, `auth.getUser(token)` for super_admin actions (it also catches revoked sessions).
- [ ] Production: SSL enforcement, network restrictions, MFA on the Supabase account, custom SMTP, CAPTCHA, Security Advisor clean.

## CleanConnect rules (decisions D6 and D7; review these on every auth, data or function change)
- Functions build a client per request: publishable key plus the caller's `Authorization: Bearer <access_token>`. Their reads and writes run as the user under RLS.
- Writes that RLS alone cannot express go through a narrow `security definer` RPC: `revoke execute ... from public, anon`; check `auth.uid()` and the role inside; `set search_path = ''`. Only the signup trigger function (`private.handle_new_user()`) lives in the non-exposed `private` schema.
- `public.profiles.role` is a single value (`user`, `pro`, `host`, `super_admin`), read by the user only for their own row, with no update grant on that column. Roles are granted only by the lead in the dashboard SQL editor, never through the API. Read the role fresh on each request; do not trust a role claim in the token.
- Only `super_admin` opens the Agents page, chats with agents or Approves. Every function verifies token and role on every request. Documented exceptions, open for the lead: the Stripe webhook and scheduled functions have no user.
- Console password gate (`__Host-` cookie) stays as a second factor on top of the super_admin session (D8, provisional).
- Behaviors verified locally on a Supabase stack (GoTrue v2.199): a tampered token gives `403 bad_jwt` from `/auth/v1/user`; an RLS-blocked PATCH returns `200` with `[]` (treat as 404/403); `anon` without a grant gets `401` / `42501`.
