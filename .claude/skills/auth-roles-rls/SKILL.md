---
name: auth-roles-rls
description: "CleanConnect's role model and server-side auth: the profiles.role table, the signup trigger, column grants, the per-request guard in Netlify Functions (getUser vs getClaims, role read fresh under RLS), the security-definer RPC checklist, and granting super_admin only by SQL. Use for any role, permission, auth RLS or function-guard change."
---

# Roles, auth RLS and the function guard (decisions D6, D7)

Worked, tested example: `knowledge/supabase-auth-engineer/examples/` (`01-profiles-auth.sql` and its tests, `02-function-guard.mjs` and its tests). Copy its shape.

## Model
- `public.profiles(id uuid pk references auth.users on delete cascade, role text not null default 'user' check (role in ('user','pro','host','super_admin')), ...)`. The roles are provisional (Marco may refine them): change the `check` in a migration, never in code.
- Roles live **only** in `profiles.role`. Never in `user_metadata` (user-editable), never trusted from a JWT claim (stale until refresh).
- **No secret key, no `service_role`, anywhere.** Browser and functions use the publishable key. A function builds a client per request: publishable key + the caller's `Authorization: Bearer`, with `persistSession`, `autoRefreshToken` and `detectSessionInUrl` all false.

## Table, trigger, grants
- `alter table ... enable row level security;` then `revoke all ... from anon, authenticated` (new tables start fully granted), then grant back `select` and `update (display_name, locale)` to `authenticated`. The only editable columns are `display_name` (≤ 80 characters, a `check`) and `locale` (`'en'` or `'es'`, a `check`); `phone` is left out until a feature needs it. No insert, delete, or update on `role`. Policies: select own row, update own row (`using` and `with check` on `id = (select auth.uid())`).
- The `after insert on auth.users` trigger calls `private.handle_new_user()`: `security definer set search_path = ''`, schema-qualified names, never reads a role from metadata, `revoke all ... from public, anon, authenticated`. Only trigger-only functions (the signup trigger, the `role_changes` audit trigger) live in `private` (a non-exposed schema). A failing trigger blocks every sign-up, so test it with a sign-up carrying `{"role":"super_admin"}` metadata.
- A blocked `UPDATE` through RLS returns HTTP 200 with `[]`, and a missing grant returns `42501`. Treat "0 rows" as not found.

## The guard (every function, every request)
1. Read `Authorization: Bearer <jwt>`; none or malformed is **401**.
2. Verify the caller: **`getClaims(jwt)`** (ES256/JWKS, local, no per-request call) for ordinary requests; **`getUser(jwt)`** for super_admin actions (Agents page data, chat, Approve), because it asks the Auth server and so catches revoked sessions. Expired, tampered (Auth answers 403 `bad_jwt`) or revoked is **401**. Auth outage is **503**: fail closed.
3. Read the role **fresh** from `public.profiles` as the caller under RLS (`select role where id = <sub>`). No row, or the wrong role, is **403**. Never cache the role across requests.
4. Act as the user: writes run under RLS or through a narrow RPC, never with a privileged key.
- Treat `GET /auth/v1/user` (what `getUser` calls) as rate-limited per IP until verified (being checked), and all function calls share the egress IP: keep it to low-volume admin actions.
- Documented exceptions (open question for the lead): the Stripe webhook (verified by its signature) and scheduled functions (called by Netlify). Everything else runs the guard.
- The Agent Console keeps its `__Host-` password cookie as a second factor on top of a super_admin session (provisional D8).

## `security definer` RPC checklist
- [ ] Needed? Prefer a plain policy; an RPC is for a write that must change a column the client cannot write.
- [ ] `security definer set search_path = ''`; every name schema-qualified.
- [ ] `revoke execute on function ... from public, anon;` (Postgres grants execute to `public`), then grant to `authenticated` only if signed-in users call it.
- [ ] Inside: `auth.uid()` null raises; read the caller's role from `public.profiles`; check the role; validate every argument; no dynamic SQL built from arguments.
- [ ] Returns only the fields the caller may see, one narrow action per function.
- [ ] pgTAP: anon is refused (`42501`), wrong role is refused, right role works, `proconfig` has the empty `search_path`.

## Granting super_admin
Only the lead, in the Supabase dashboard SQL editor: `update public.profiles set role = 'super_admin' where id = (select id from auth.users where email = '...');`. There is no API, function or console path that sets a role. Demotion is the same statement; because the guard reads the role fresh, it takes effect on the next request even though the old JWT lives until `exp`.

## Review before merge
`security-expert` signs off on any change here. Test matrix: anon, owner, stranger, each role, token missing/expired/tampered, role changed mid-session.
