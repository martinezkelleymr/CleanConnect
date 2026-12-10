---
name: auth-roles-rls
description: "CleanConnect's role model and server-side auth: the profiles.role table, the signup trigger, column grants, the per-request guard in Netlify Functions (getUser vs getClaims, role read fresh under RLS, the aal2 TOTP step for super_admin), the security-definer RPC checklist, and granting super_admin only by SQL after TOTP enrollment. Use for any role, permission, auth RLS, MFA or function-guard change."
---

# Roles, auth RLS and the function guard (decisions D6, D7)

Worked, tested example: `knowledge/supabase-auth-engineer/examples/` (`01-profiles-auth.sql` and its tests, `02-function-guard.mjs` and its tests). Copy its shape.

## Model
- `public.profiles(id uuid pk references auth.users on delete cascade, role text not null default 'user' check (role in ('user','pro','host','super_admin')), ...)`. The roles are provisional (Marco may refine them): change the `check` in a migration, never in code.
- Roles live **only** in `profiles.role`. Never in `user_metadata` (user-editable), never trusted from a JWT claim (stale until refresh).
- **No secret key, no `service_role`, anywhere.** Browser and functions use the publishable key. A function builds a client per request: publishable key + the caller's `Authorization: Bearer`, with `persistSession`, `autoRefreshToken` and `detectSessionInUrl` all false.

## Table, trigger, grants
- `alter table ... enable row level security;` then `revoke all ... from anon, authenticated` (new tables start fully granted), then grant back `select` and `update (display_name, locale)` to `authenticated`. The only editable columns are `display_name` (≤ 80 characters, a `check`) and `locale` (`'en'` or `'es'`, a `check`); `phone` is left out until a feature needs it. No insert, delete, or update on `role`. Policies: select own row, update own row (`using` and `with check` on `id = (select auth.uid())`).
- The `after insert on auth.users` trigger calls `private.handle_new_user()`: `security definer set search_path = ''`, schema-qualified names, never reads a role from metadata, `revoke all ... from public, anon, authenticated`. Only trigger functions (the signup trigger, the `role_changes` audit trigger, the booking and pro triggers) and private helpers (`booking_rules`, `provider_rules`, `assert_active_pro`; called only by definer code, no client execute) live in `private` (a non-exposed schema). A failing trigger blocks every sign-up, so test it with a sign-up carrying `{"role":"super_admin"}` metadata.
- A blocked `UPDATE` through RLS returns HTTP 200 with `[]`, and a missing grant returns `42501`. Treat "0 rows" as not found.

## The guard (every function, every request)
1. Read `Authorization: Bearer <jwt>`; none or malformed is **401**.
2. Verify the caller: **`getClaims(jwt)`** (ES256/JWKS, local, no per-request call) for ordinary requests; **`getUser(jwt)`** for super_admin actions (Agents page data, chat, Approve), because it asks the Auth server and so catches revoked sessions. Expired, tampered (Auth answers 403 `bad_jwt`) or revoked is **401**. Auth outage is **503**: fail closed.
3. Read the role **fresh** from `public.profiles` as the caller under RLS (`select role where id = <sub>`). No row, or the wrong role, is **403 forbidden**. Never cache the role across requests.
4. **`aal2` for `super_admin` (D10.3, TOTP is required, not optional).** Only after the role check passes: the token's `aal` claim must be exactly `"aal2"` (a missing claim counts as `aal1`), the `amr` claim (an array of `{ method, timestamp }`, most recent first) must contain `method: 'totp'` **anywhere in the list** (`amr[0]` can be another method such as `token_refresh`; never read `amr[0]`), **and** the `getUser()` answer's `user.factors` must hold a factor with `factor_type === 'totp'` and `status === 'verified'` (a `recovery_code` factor is born verified, so the type matters). Otherwise **403 `mfa_required`**. The role check comes first, so a non-admin always gets `forbidden` and never learns that a second factor exists. If the lead later adopts TOTP **freshness** (a recent TOTP step), measure it from the `timestamp` of the entry whose `method` is `totp`, never from `amr[0]`: a token refresh puts a newer, unrelated entry first and would make a stale TOTP look fresh. Checked on every request, never cached (an unenroll then takes effect at once, although tokens drop to `aal1` only at the next refresh). The guard returns `session_id` and `aal` too: the console cookie is bound to both.
5. Act as the user: writes run under RLS or through a narrow RPC, never with a privileged key.
- Treat `GET /auth/v1/user` (what `getUser` calls) as rate-limited per IP until verified (being checked), and all function calls share the egress IP: keep it to low-volume admin actions.
- Documented exceptions (decided): the Stripe webhook (D9, ADR 0002: signature checked in the Netlify Function, writes only through the `anon`-executable RPC `apply_stripe_event`, which checks an HMAC instead of `auth.uid()`), the scheduled keep-alive, signed background-job triggers, and later per-job HMAC RPCs the lead approves. Everything else runs the guard.
- The Agent Console keeps its `__Host-` password cookie on top of a super_admin session at `aal2` (D8, amended by D10.3): TOTP is something you have, the console password something you know.

## `security definer` RPC checklist
- [ ] Needed? Prefer a plain policy; an RPC is for a write that must change a column the client cannot write.
- [ ] `security definer set search_path = ''`; every name schema-qualified.
- [ ] `revoke execute on function ... from public, anon;` (Postgres grants execute to `public`), then grant to `authenticated` only if signed-in users call it.
- [ ] Inside: `auth.uid()` null raises; read the caller's role from `public.profiles`; check the role; validate every argument; no dynamic SQL built from arguments.
- [ ] Returns only the fields the caller may see, one narrow action per function.
- [ ] pgTAP: anon is refused (`42501`), wrong role is refused, right role works, `proconfig` has the empty `search_path`.

## Granting super_admin (enrollment order matters)
Only the lead, in the Supabase dashboard SQL editor: `update public.profiles set role = 'super_admin' where id = (select id from auth.users where email = '...');`. There is no API, function or console path that sets a role. Demotion is the same statement; because the guard reads the role fresh, it takes effect on the next request even though the old JWT lives until `exp`.
- **Enroll before the grant (D10.3, proposed default).** Supabase lets an `aal1` session enroll the **first** TOTP factor (a second one needs `aal2`), so anyone with the password could enroll first. Order: the new admin signs up as an ordinary `user`, enrolls **and verifies** TOTP (`mfa.enroll`, `challenge`, `verify`), and only then does the lead run the `update`, written so it changes nothing without a verified factor: add `and exists (select 1 from auth.mfa_factors f where f.user_id = '<uuid>' and f.factor_type = 'totp' and f.status = 'verified')` to the `where` (`UPDATE 0` means do not grant). The guard also requires a verified factor, so a `super_admin` without one cannot use the console. Afterwards the lead sets the dashboard TOTP option to "Verify Enabled" on production to stop new enrollments (never "Disabled": that locks everyone out), and `mfa_max_enrolled_factors` is suggested at 2. Enroll a second authenticator right away.
- **Lost authenticator (both lost; docs/06 §16 item 4b, F19):** the lead runs it in the SQL editor, never through the app or an API, in this order: confirm identity out of band, **demote first** (`role = 'user'`), remove the factors, delete the user's sessions, open enrollment, the person enrolls **two** authenticators, check, re-grant with the factor-checked `update`, lock enrollment again. Without the demote, anyone with the password could enroll a factor in the gap. Notes: `knowledge/supabase-auth-engineer/docs/mfa-totp.md`.

## Review before merge
`security-expert` signs off on any change here. Test matrix: anon, owner, stranger, each role, token missing/expired/tampered, role changed mid-session, and for `super_admin` routes: **aal2 with totp in `amr` and a verified TOTP factor (allowed), aal1 (`mfa_required`), no `aal` claim (`mfa_required`), aal2 without totp in `amr` (`mfa_required`), aal2 with no verified factor (`mfa_required`, including a verified phone or recovery-code factor), unenrolled (`mfa_required`), a non-admin at aal1 (`forbidden`, never `mfa_required`)**. All of these are in `02-function-guard.test.mjs`.
