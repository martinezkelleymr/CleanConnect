---
name: supabase-rls
description: "Write and review Row Level Security policies and grants for CleanConnect's Supabase tables. Use for any table, view, storage bucket or policy change."
---

# Row Level Security and grants

## Model
- Publishable key → role `anon` (signed out) or `authenticated` (signed in). The secret key → `service_role`, which **bypasses RLS**; it is used only in functions.
- Postgres checks **grants first**, then RLS. A missing grant gives a permission error; a policy that matches nothing gives an empty result.

## Rules
- RLS is enabled on **every** table in exposed schemas. No exceptions.
- Write one policy per action (`select`, `insert`, `update`, `delete`) and per role, with a clear name.
- Use `(select auth.uid())` (wrapped in `select`, for performance), and index the compared columns.
- `update` policies need both `using` and `with check`.
- Clients get **no insert/update policy** on columns that carry money or trust (`bookings.price_cents`, `status`, `pros.rating`, `background_check_status`). Functions write them with the secret key.
- Don't base authorization on `user_metadata` (users can edit it). Use the `profiles.roles` table or `app_metadata`.
- Storage: a private `job-photos` bucket. Path `{booking_id}/...`. Policies check that `auth.uid()` is the booking's customer or assigned pro.
- Realtime follows RLS; subscribe only to tables with correct select policies.

## Review checklist
- [ ] Can `anon` read anything private?  - [ ] Can user A read or change user B's rows?
- [ ] Can a customer set price or status?  - [ ] Can a pro see access notes for jobs not assigned to them?
- [ ] pgTAP tests cover each case above.
