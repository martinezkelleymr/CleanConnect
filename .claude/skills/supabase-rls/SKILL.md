---
name: supabase-rls
description: "Write and review Row Level Security policies and grants for CleanConnect's Supabase tables. Use for any table, view, storage bucket or policy change."
---

# Row Level Security and grants

## Model
- The publishable key gives role `anon` (signed out) or `authenticated` (signed in). That is the only key, in the browser and in functions (decision D6). **No secret key, no `service_role`, nothing that bypasses RLS.**
- Functions call Supabase with the publishable key plus the caller's `Authorization: Bearer <access_token>`, so their reads and writes run as the user under RLS.
- Postgres checks **grants first**, then RLS. A missing grant gives a permission error; a policy that matches nothing gives an empty result.

## Rules
- RLS is enabled on **every** table in exposed schemas. No exceptions.
- Supabase grants everything on new `public` tables to `anon` and `authenticated`, so for **every table**: `revoke all on <table> from anon, authenticated` first, then add only the explicit table or column grants it needs.
- Write one policy per action (`select`, `insert`, `update`, `delete`) and per role, with a clear name.
- Use `(select auth.uid())` (wrapped in `select`, for performance), and index the compared columns.
- `update` policies need both `using` and `with check`.
- Clients get **no update grant** on columns that carry money or trust (`bookings.price_cents`, `pros.rating`, `background_check_status`); use column-level grants. Status changes and trusted writes go through a narrow `security definer` RPC: `revoke execute ... from public, anon`; check `auth.uid()` and the role inside; `set search_path = ''`. Only trigger functions (the signup trigger, the role guard trigger, the `role_changes` audit trigger, the booking and pro triggers) and private helpers (`booking_rules`, `provider_rules`, `assert_active_pro`; called only by definer code, no client execute) live in the non-exposed `private` schema.
- `profiles.role` is a single value (`user`, `pro`, `host`, `super_admin`), granted only by the lead through the dashboard SQL editor. Users have no update grant on it. Role and auth flows belong to `supabase-auth-engineer` (skill `auth-roles-rls`).
- A write blocked by RLS returns HTTP 200 with `[]`: functions must treat an empty result as 404/403, not success.
- Don't base authorization on `user_metadata` (users can edit it). Use `profiles.role` (read under RLS).
- Storage: a private `job-photos` bucket. Path `{booking_id}/...`. Policies check that `auth.uid()` is the booking's customer or assigned pro.
- Realtime follows RLS; subscribe only to tables with correct select policies.

## Review checklist
- [ ] Can `anon` read anything private?  - [ ] Can user A read or change user B's rows?
- [ ] Can a customer set price or status?  - [ ] Can a pro see access notes for jobs not assigned to them?
- [ ] pgTAP tests cover each case above.
