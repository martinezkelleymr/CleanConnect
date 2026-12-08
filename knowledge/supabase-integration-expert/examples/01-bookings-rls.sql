-- Example 1: a bookings table with RLS, written the way the Supabase RLS guide recommends.
-- Source: https://supabase.com/docs/guides/database/postgres/row-level-security
-- Customers see and create their own bookings and can cancel them while still requested;
-- the assigned pro sees them and moves them forward; anon sees nothing.
-- Policies use (select auth.uid()) and indexed columns. There is no secret key and no
-- service_role (decision D6): every write below runs as the signed-in user, under RLS.
-- Status values match docs/03-architecture.md.

create table public.bookings (
  id          uuid primary key default gen_random_uuid(),
  customer_id uuid not null references auth.users (id),
  pro_id      uuid references auth.users (id),
  status      text not null default 'requested'
              check (status in ('requested','accepted','in_progress','completed','cancelled','disputed')),
  price_cents integer not null check (price_cents > 0),
  created_at  timestamptz not null default now()
);

alter table public.bookings enable row level security;

create index bookings_customer_id_idx on public.bookings (customer_id);
create index bookings_pro_id_idx      on public.bookings (pro_id);

-- Grants are checked before RLS: anon gets nothing at all. Authenticated users may change only
-- `status` (column-level grant); money and trust columns have no client update grant.
revoke all on public.bookings from anon, authenticated;
grant select, insert on public.bookings to authenticated;
grant update (status) on public.bookings to authenticated;

create policy "customer or pro can read booking"
  on public.bookings for select to authenticated
  using ((select auth.uid()) = customer_id or (select auth.uid()) = pro_id);

-- OPEN QUESTION (D6, for Lloyd/Penny): price_cents is client-supplied here. Without a server-only
-- credential, a trusted price must be computed inside a narrow security definer RPC (from a prices
-- table), not accepted from the caller. Replace this policy when that RPC exists.
create policy "customer creates own booking"
  on public.bookings for insert to authenticated
  with check ((select auth.uid()) = customer_id and status = 'requested' and pro_id is null);

create policy "customer cancels own requested booking"
  on public.bookings for update to authenticated
  using ((select auth.uid()) = customer_id and status = 'requested')
  with check ((select auth.uid()) = customer_id and status = 'cancelled');

create policy "assigned pro moves booking forward"
  on public.bookings for update to authenticated
  using ((select auth.uid()) = pro_id)
  with check ((select auth.uid()) = pro_id and status in ('accepted','in_progress','completed'));
