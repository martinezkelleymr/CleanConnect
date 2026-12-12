---
name: auth-roles-rls
description: "CleanConnect's role model and server-side auth: the profiles.role table, the signup trigger, column grants, the per-request guard in Netlify Functions (getUser vs getClaims, role read fresh under RLS, no TOTP step for super_admin since D14), the security-definer RPC checklist, and granting super_admin only by SQL, by the lead. Use for any role, permission, auth RLS, MFA or function-guard change."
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
4. **No `aal2` step for `super_admin` (D14, 2026-12-12; supersedes D10.3 and D13.4).** `aal1` is enough: the guard does **not** check `aal`, `amr` or `user.factors` (an `aal2` token passes too), and no route returns `mfa_required` (the code stays reserved). The gate on a `super_admin` route is the Supabase sign-in, the role read fresh in step 3, and the `__Host-cc_console` cookie bound to `sub` and `session_id` (no `aal` field; `login` mints it with no console password and no body, D15). The guard returns `session_id` for that binding. Risk the lead accepted (D15): the sign-in password (or Google account) alone reaches the console, and approves to `main` once `GITHUB_TOKEN` is set; the compensating controls are listed in D15.
   - **Turning TOTP back on (D14, in this order, after a new decision entry by the lead):** (a) each `super_admin` enrolls an authenticator and a backup at `aal1` and the lead's read-only query shows a verified TOTP factor for each; (b) restore the D10.3 step **after** the role check (`aal` exactly `"aal2"`, a `totp` entry **anywhere** in `amr`, never `amr[0]`, and a `totp`/`verified` factor in the `getUser()` answer, else 403 `mfa_required`; the role check stays first so non-admins never learn about MFA), the cookie's `aal` field and its check at `login` and on every request, and the `/auth/mfa` screens; `security-expert` signs off, `qa-engineer` restores the MFA tests; (c) after that deploy rotate `CONSOLE_COOKIE_SECRET`; (d) decide TOTP freshness again (measure from the `timestamp` of the `totp` entry, never `amr[0]`). The runnable design is the opt-in `requireTotp` in `02-function-guard.mjs`; notes: `knowledge/supabase-auth-engineer/docs/mfa-totp.md`.
5. Act as the user: writes run under RLS or through a narrow RPC, never with a privileged key.
- Treat `GET /auth/v1/user` (what `getUser` calls) as rate-limited per IP until verified (being checked), and all function calls share the egress IP: keep it to low-volume admin actions.
- Documented exceptions (decided): the Stripe webhook (D9, ADR 0002: signature checked in the Netlify Function, writes only through the `anon`-executable RPC `apply_stripe_event`, which checks an HMAC instead of `auth.uid()`), the scheduled keep-alive, signed background-job triggers, and later per-job HMAC RPCs the lead approves. Everything else runs the guard.
- The Agent Console keeps its `__Host-` cookie on top of a super_admin session at `aal1` or higher. There is **no console password since D15** (it superseded the password parts of D8 and D14), so the Supabase sign-in is the only factor in front of the console. Restore point (RG8): before `GITHUB_TOKEN` is set, or payments go live, restore the console password (D15) and TOTP (D14) through new lead entries.

## `security definer` RPC checklist
- [ ] Needed? Prefer a plain policy; an RPC is for a write that must change a column the client cannot write.
- [ ] `security definer set search_path = ''`; every name schema-qualified.
- [ ] `revoke execute on function ... from public, anon;` (Postgres grants execute to `public`), then grant to `authenticated` only if signed-in users call it.
- [ ] Inside: `auth.uid()` null raises; read the caller's role from `public.profiles`; check the role; validate every argument; no dynamic SQL built from arguments.
- [ ] Returns only the fields the caller may see, one narrow action per function.
- [ ] pgTAP: anon is refused (`42501`), wrong role is refused, right role works, `proconfig` has the empty `search_path`.

## Granting super_admin
Only the lead, in the Supabase dashboard SQL editor: `update public.profiles set role = 'super_admin' where id = (select id from auth.users where email = '...');`. There is no API, function or console path that sets a role. Demotion is the same statement; because the guard reads the role fresh, it takes effect on the next request even though the old JWT lives until `exp`. At most 2 `super_admin` accounts (D14); the lead checks them weekly with a read-only `select` of the `super_admin` rows and of `private.role_changes`.
- **D14: no enroll-before-grant order and no factor-checked `update`.** Authenticators already enrolled may stay; nothing checks them. If TOTP is turned back on, the enrollment order, the factor-checked grant and the lost-authenticator runbook (docs/06 §16 item 4b, F19) come back: they are kept in D10.3 (docs/decisions.md) and in `knowledge/supabase-auth-engineer/docs/mfa-totp.md`.
- **Account takeover now means console access, and approving to `main` once `GITHUB_TOKEN` is set (D15):** if a `super_admin`'s password or Google account may be stolen, handle it as an incident: demote by SQL, delete the user's sessions, rotate `CONSOLE_COOKIE_SECRET`.

## Review before merge
`security-expert` signs off on any change here. Test matrix: anon, owner, stranger, each role, token missing/expired/tampered, role changed mid-session, and for `super_admin` routes (D14): **allowed at `aal1`, at `aal2` and with no `aal` claim, whatever the factors; a non-admin is `forbidden`; no response is ever `mfa_required`**. All of these are in `02-function-guard.test.mjs`; the D10.3 cases there run with `requireTotp: true` and only guard the restore path.
