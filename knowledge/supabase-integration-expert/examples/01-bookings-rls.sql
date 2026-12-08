-- Example 1: bookings with RLS and security definer RPCs, as in docs/03-architecture.md section 5.3.
-- Sources: https://supabase.com/docs/guides/database/postgres/row-level-security
--          https://supabase.com/docs/guides/database/functions (security definer, search_path)
--
-- The rule (decision D6, no secret key): a browser holding the user's token can call PostgREST
-- directly with the same publishable key the Netlify Functions use, so the function is not the wall;
-- Postgres is. Therefore:
--   * `authenticated` can only SELECT bookings. No insert/update/delete grant, no such policy.
--   * A booking is created only by public.create_booking(), which reads the size from the property row
--     and computes the price in SQL (integer cents) from public.service_prices. The caller supplies no price.
--   * Status moves only through narrow RPCs (accept_job, start_job and cancel_booking here; complete_job
--     follows the same pattern). Each checks the caller's role in the booking (the assigned pro, or for
--     cancel_booking the customer) AND that the current status allows the move, so 'cancelled' is final.
--   * Every definer RPC: set search_path = '', schema-qualified names, auth.uid() checked inside,
--     execute revoked from public and anon.
-- Out of scope here: assigning a pro (the tests seed pro_id as the database owner), the role check
-- against public.profiles (add `and exists (select 1 from public.profiles ...)` in the real repo),
-- payments, add_payment, the exact fee rounding (Penny's) and the bookable-window rules (Marco/Penny's).

create table public.properties (
  id       uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  beds     int not null check (beds between 0 and 20),
  baths    numeric not null check (baths between 0 and 20),
  sq_ft    int check (sq_ft > 0)
);
alter table public.properties enable row level security;
create index properties_owner_id_idx on public.properties (owner_id);
revoke all on public.properties from anon, authenticated;
grant select, insert, update, delete on public.properties to authenticated;
create policy "owner manages properties" on public.properties for all to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);

-- Reference data: public to read (active rows only), written only by migrations (no write grant).
create table public.service_prices (
  code          text primary key,
  kind          text not null check (kind in ('service', 'addon')),
  base_cents    int  not null check (base_cents >= 0),
  per_bed_cents int  not null default 0 check (per_bed_cents >= 0),
  per_bath_cents int not null default 0 check (per_bath_cents >= 0),
  active        boolean not null default true
);
alter table public.service_prices enable row level security;
revoke all on public.service_prices from anon, authenticated;
grant select on public.service_prices to anon, authenticated;
create policy "active prices are public" on public.service_prices for select to anon, authenticated using (active);

create table public.bookings (
  id                 uuid primary key default gen_random_uuid(),
  customer_id        uuid not null references auth.users (id),
  pro_id             uuid references auth.users (id),
  property_id        uuid not null references public.properties (id),
  service            text not null references public.service_prices (code),
  scheduled_at       timestamptz not null,
  status             text not null default 'requested'
                     check (status in ('requested','accepted','in_progress','completed','cancelled','disputed')),
  price_cents        int not null check (price_cents > 0),
  booking_fee_cents  int not null check (booking_fee_cents >= 0),
  commission_cents   int not null check (commission_cents >= 0),
  created_at         timestamptz not null default now()
);
alter table public.bookings enable row level security;
create index bookings_customer_id_idx on public.bookings (customer_id);
create index bookings_pro_id_idx      on public.bookings (pro_id);

-- Grants are checked before RLS. anon gets nothing; authenticated gets SELECT only.
revoke all on public.bookings from anon, authenticated;
grant select on public.bookings to authenticated;

create policy "parties read bookings" on public.bookings for select to authenticated
  using ((select auth.uid()) in (customer_id, pro_id));
-- Deliberately NO insert/update/delete policy.

-- Quote: security invoker, so it runs under the caller's RLS (it sees only active prices).
-- Used by the public quote route AND by create_booking, so the quoted and charged prices cannot drift.
create function public.quote_price(p_service text, p_beds int, p_baths numeric, p_addons text[] default '{}')
returns int language sql stable security invoker set search_path = '' as $$
  select (s.base_cents
          + coalesce(p_beds, 0) * s.per_bed_cents
          + ceil(coalesce(p_baths, 0))::int * s.per_bath_cents
          + coalesce((select sum(a.base_cents) from public.service_prices a
                      where a.kind = 'addon' and a.active and a.code = any (coalesce(p_addons, '{}'))), 0))::int
  from public.service_prices s
  where s.kind = 'service' and s.active and s.code = p_service $$;
revoke all on function public.quote_price(text, int, numeric, text[]) from public;
grant execute on function public.quote_price(text, int, numeric, text[]) to anon, authenticated;

create function public.create_booking(p_property_id uuid, p_service text, p_scheduled_at timestamptz,
                                       p_addons text[] default '{}')
returns table (booking_id uuid, price_cents int, booking_fee_cents int, total_cents int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid   uuid := auth.uid();
  v_prop  public.properties;
  v_price int;
  v_fee   int;
  v_id    uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  -- Owned by the caller, or not found: the same error for "missing" and "not yours", so nothing leaks.
  select * into v_prop from public.properties where id = p_property_id and owner_id = v_uid;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if p_scheduled_at is null or p_scheduled_at <= now() or p_scheduled_at > now() + interval '1 year' then
    raise exception 'invalid_input: scheduled_at' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(coalesce(p_addons, '{}')) as x(code)
             where not exists (select 1 from public.service_prices a
                               where a.kind = 'addon' and a.active and a.code = x.code)) then
    raise exception 'invalid_input: addon' using errcode = '22023';
  end if;
  -- The size comes from the property row, never from the caller; the price is computed here.
  v_price := public.quote_price(p_service, v_prop.beds, v_prop.baths, p_addons);
  if v_price is null then raise exception 'invalid_input: service' using errcode = '22023'; end if;
  v_fee := greatest(round(v_price * 0.07), 500)::int;
  insert into public.bookings (customer_id, property_id, service, scheduled_at, status,
                               price_cents, booking_fee_cents, commission_cents)
  values (v_uid, v_prop.id, p_service, p_scheduled_at, 'requested', v_price, v_fee, round(v_price * 0.13)::int)
  returning id into v_id;
  return query select v_id, v_price, v_fee, v_price + v_fee;
end $$;
revoke all on function public.create_booking(uuid, text, timestamptz, text[]) from public, anon, authenticated;
grant execute on function public.create_booking(uuid, text, timestamptz, text[]) to authenticated;

-- One narrow RPC per business action. The caller must be the ASSIGNED pro, and the current status must
-- allow the move (requested -> accepted -> in_progress). Anything else, including any move out of
-- 'cancelled', is refused. The row is locked so two calls cannot both succeed.
create function public.accept_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_status text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select status into v_status from public.bookings where id = p_booking_id and pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status <> 'requested' then raise exception 'invalid_transition: % -> accepted', v_status using errcode = '55000'; end if;
  update public.bookings set status = 'accepted' where id = p_booking_id;
  return 'accepted';
end $$;
revoke all on function public.accept_job(uuid) from public, anon, authenticated;
grant execute on function public.accept_job(uuid) to authenticated;

create function public.start_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_status text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select status into v_status from public.bookings where id = p_booking_id and pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status <> 'accepted' then raise exception 'invalid_transition: % -> in_progress', v_status using errcode = '55000'; end if;
  update public.bookings set status = 'in_progress' where id = p_booking_id;
  return 'in_progress';
end $$;
revoke all on function public.start_job(uuid) from public, anon, authenticated;
grant execute on function public.start_job(uuid) to authenticated;

-- The customer cancels their own booking, only while it is 'requested' or 'accepted'. Not the pro, not a
-- stranger: both get the same not_found as a missing booking. Once started, completed, cancelled or
-- disputed, the status is final here (55000). Refunds and fees on cancellation are Penny's, not here.
create function public.cancel_booking(p_booking uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_status text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select status into v_status from public.bookings where id = p_booking and customer_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status not in ('requested', 'accepted') then raise exception 'invalid_transition: % -> cancelled', v_status using errcode = '55000'; end if;
  update public.bookings set status = 'cancelled' where id = p_booking;
  return 'cancelled';
end $$;
revoke all on function public.cancel_booking(uuid) from public, anon, authenticated;
grant execute on function public.cancel_booking(uuid) to authenticated;
