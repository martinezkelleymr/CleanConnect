# Row Level Security (RLS)

Source: https://supabase.com/docs/guides/database/postgres/row-level-security

- RLS must be **enabled on every table in an exposed schema** (`public` by default). Tables created in the Table Editor get it automatically; tables created in SQL do not: `alter table public.bookings enable row level security;`
- With RLS on and **no policy**, the publishable (anon) key sees no rows. Policies act as an implicit `WHERE` clause added to every query.
- Policies are per operation: `select` uses `USING`; `insert` uses `WITH CHECK`; `update` uses both (`USING` picks rows, `WITH CHECK` checks the new row) and also needs a matching `select` policy; `delete` uses `USING`.
- Target a role with `to authenticated` / `to anon`. Supabase maps requests to these Postgres roles: no JWT gives `anon`; a signed-in JWT gives `authenticated`.
- Helpers: `auth.uid()` returns the user id from the JWT (`sub`); `auth.jwt()` returns the whole claims object. Use `raw_app_meta_data` (via `auth.jwt() -> 'app_metadata'`) for authorization data; **never `user_metadata`**, which the user can change.
- `auth.uid()` returns `null` for unauthenticated requests, so write `auth.uid() is not null and auth.uid() = user_id` when it matters.
- Performance (from the same page):
  - wrap functions in a sub-select, `(select auth.uid()) = user_id`, so Postgres evaluates them once per statement (an initPlan), not once per row;
  - add indexes on columns used in policies (`create index on bookings (customer_id)`);
  - add `to authenticated` so policies are skipped for `anon`;
  - add explicit filters in client queries (`.eq('customer_id', uid)`) even though RLS already filters;
  - prefer `security definer` helper functions in a non-exposed schema for joins to other tables.
- **Bypassing RLS:** Supabase's `service_role` (secret key) has `BYPASSRLS`; CleanConnect does not use it anywhere (decision D6). Views bypass RLS by default unless created with `with (security_invoker = true)` (Postgres 15+). Table owners and `security definer` functions also bypass it, so every `security definer` function must `revoke execute ... from public, anon`, check `auth.uid()` and the role inside, and `set search_path = ''`.

CleanConnect application: every table in `public` enables RLS in the same migration that creates it. There is no secret key. Money, status and trust columns have no client update grant (use column-level grants); they change only through narrow `security definer` RPCs. Roles live in `public.profiles.role`, granted only by SQL (see `auth.md`).
