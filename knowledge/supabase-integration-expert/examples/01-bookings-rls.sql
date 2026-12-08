-- Example 1: a bookings table with RLS, written the way the Supabase RLS guide recommends.
-- Source: https://supabase.com/docs/guides/database/postgres/row-level-security
-- Customers see and create their own bookings; the assigned pro sees and updates them;
-- anon sees nothing. Policies use (select auth.uid()) and indexed columns.

create table public.bookings (
  id          uuid primary key default gen_random_uuid(),
  customer_id uuid not null references auth.users (id),
  pro_id      uuid references auth.users (id),
  status      text not null default 'requested'
              check (status in ('requested','confirmed','completed','cancelled')),
  price_cents integer not null check (price_cents > 0),
  created_at  timestamptz not null default now()
);

alter table public.bookings enable row level security;

create index bookings_customer_id_idx on public.bookings (customer_id);
create index bookings_pro_id_idx      on public.bookings (pro_id);

-- Grants are checked before RLS: anon gets nothing at all.
revoke all on public.bookings from anon;
grant select, insert, update on public.bookings to authenticated;

create policy "customer or pro can read booking"
  on public.bookings for select to authenticated
  using ((select auth.uid()) = customer_id or (select auth.uid()) = pro_id);

create policy "customer creates own booking"
  on public.bookings for insert to authenticated
  with check ((select auth.uid()) = customer_id and status = 'requested' and pro_id is null);

create policy "assigned pro updates booking"
  on public.bookings for update to authenticated
  using ((select auth.uid()) = pro_id)
  with check ((select auth.uid()) = pro_id);
