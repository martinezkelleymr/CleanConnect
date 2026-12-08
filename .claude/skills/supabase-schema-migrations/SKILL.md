---
name: supabase-schema-migrations
description: "Design CleanConnect's Postgres schema in Supabase and write SQL migrations. Use when adding or changing tables, columns, indexes, views or functions."
---

# Supabase schema and migrations

- Migrations live in `supabase/migrations/<timestamp>_<name>.sql`, created with `supabase migration new <name>`. **Never edit a migration that has already been applied**; add a new one.
- Every new table in `public` must: `enable row level security`, have policies in the same migration, use `uuid` keys (`gen_random_uuid()`), and have `created_at timestamptz default now()`.
- Core tables: `profiles`, `pros`, `properties`, `bookings`, `reviews`, then `services` (price table), `payouts`, `messages`, `job_photos`.
- Money is stored in `*_cents int`. Statuses use `text` + `check (...)` (easier to change than enums).
- Index foreign keys and every column used in RLS policies (`customer_id`, `pro_id`, `owner_id`).
- Hide sensitive columns (e.g. `properties.access_notes`) behind a `security definer` function or a view that checks that the caller is the assigned pro for an active booking.
- Free-plan budget: 500 MB. Don't store logs or large JSON in Postgres; photos go in Storage.
- Test with `supabase start` + `supabase db reset` locally. Every migration needs pgTAP tests (see test-automation).
- Destructive changes (drop or rename) take two steps: add the new thing and backfill, then remove the old thing in a later release.

Reference: `docs/03-architecture.md` §2.
