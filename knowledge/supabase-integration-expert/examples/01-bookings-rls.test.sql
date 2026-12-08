-- Tests for 01-bookings-rls.sql. Each check raises an exception on failure.
-- In the real repo these are pgTAP tests run with `supabase test db`.
-- There is no secret key / service_role: test data is seeded as the database owner.
\set ON_ERROR_STOP on

-- Helper: run a statement and require a specific SQLSTATE (works under any role: it is security invoker).
create function pg_temp.throws(stmt text, expected text) returns void language plpgsql as $$
declare got text;
begin
  begin execute stmt; exception when others then got := sqlstate; end;
  if got is null then raise exception 'expected % but it succeeded: %', expected, stmt; end if;
  if got <> expected then raise exception 'expected % but got % for: %', expected, got, stmt; end if;
end $$;

\o /dev/null
insert into auth.users (id) values
  ('11111111-1111-1111-1111-111111111111'),  -- customer A
  ('22222222-2222-2222-2222-222222222222'),  -- customer B
  ('33333333-3333-3333-3333-333333333333'),  -- pro P (assigned)
  ('44444444-4444-4444-4444-444444444444');  -- pro Q (not assigned)

insert into public.properties (id, owner_id, beds, baths, sq_ft) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 3, 2, 1500),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '22222222-2222-2222-2222-222222222222', 1, 1, 600);

insert into public.service_prices (code, kind, base_cents, per_bed_cents, per_bath_cents, active) values
  ('standard',      'service',  8000, 1500, 1000, true),
  ('deep',          'service', 12000, 2000, 1500, false),   -- inactive
  ('inside_fridge', 'addon',    2500,    0,    0, true),
  ('oven',          'addon',    3000,    0,    0, false);   -- inactive

-- Seeded bookings (pro assignment and cancellation are out of scope: seeded as the owner).
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents) values
  ('c0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '2 days', 'requested', 14500, 1015, 1885),
  ('c0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '3 days', 'cancelled', 14500, 1015, 1885),
  ('c0000000-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', null,                                   'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'standard', now() + interval '4 days', 'requested',  9500,  665, 1235),
  ('c0000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '5 days', 'accepted',  14500, 1015, 1885),
  ('c0000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '6 days', 'in_progress', 14500, 1015, 1885);

-- Structure: every security definer function pins search_path = '' and is not executable by public/anon.
do $$ begin
  if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and prosecdef
             and not (coalesce(proconfig, '{}')::text[] @> array['search_path=""'])) then
    raise exception 'a security definer function lacks set search_path = ''''';
  end if;
  if (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and prosecdef) <> 4 then
    raise exception 'expected 4 security definer functions';
  end if;
  if has_function_privilege('anon', 'public.create_booking(uuid,text,timestamptz,text[])', 'execute')
     or has_function_privilege('anon', 'public.accept_job(uuid)', 'execute')
     or has_function_privilege('anon', 'public.start_job(uuid)', 'execute')
     or has_function_privilege('anon', 'public.cancel_booking(uuid)', 'execute') then
    raise exception 'anon must not execute the booking RPCs';
  end if;
  if not has_function_privilege('authenticated', 'public.cancel_booking(uuid)', 'execute') then
    raise exception 'authenticated must execute cancel_booking';
  end if;
  if not has_function_privilege('authenticated', 'public.create_booking(uuid,text,timestamptz,text[])', 'execute') then
    raise exception 'authenticated must execute create_booking';
  end if;
  if has_table_privilege('authenticated', 'public.bookings', 'insert')
     or has_table_privilege('authenticated', 'public.bookings', 'update')
     or has_table_privilege('authenticated', 'public.bookings', 'delete') then
    raise exception 'authenticated must have SELECT only on bookings';
  end if;
  if not has_table_privilege('authenticated', 'public.bookings', 'select') then
    raise exception 'authenticated must be able to select bookings';
  end if;
end $$;

-- Customer A: reads own bookings only; cannot write directly, whatever the price.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
do $$ begin
  if (select count(*) from public.bookings) <> 4 then raise exception 'A should see 4 bookings'; end if;
end $$;
select pg_temp.throws($q$insert into public.bookings (customer_id, property_id, service, scheduled_at, price_cents, booking_fee_cents, commission_cents)
  values ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '1 day', 1, 0, 0)$q$, '42501');
select pg_temp.throws($q$update public.bookings set price_cents = 1$q$, '42501');
select pg_temp.throws($q$update public.bookings set status = 'cancelled'$q$, '42501');
select pg_temp.throws($q$update public.bookings set status = 'accepted'$q$, '42501');
select pg_temp.throws($q$delete from public.bookings$q$, '42501');
-- There is no way to pass a price to create_booking.
select pg_temp.throws($q$select * from public.create_booking(p_property_id => 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  p_service => 'standard', p_scheduled_at => now() + interval '1 day', p_price_cents => 1)$q$, '42883');
-- A cannot call the pro's RPCs (not the assigned pro: not_found).
select pg_temp.throws($q$select public.accept_job('c0000000-0000-0000-0000-000000000001')$q$, 'P0002');
rollback;

-- create_booking stores the SQL price, computed from the property row and service_prices.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
do $$ declare r record; stored record; begin
  select * into r from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '1 day');
  -- 8000 + 3 beds * 1500 + 2 baths * 1000 = 14500; fee = 7% = 1015; total = 15515
  if r.price_cents <> 14500 or r.booking_fee_cents <> 1015 or r.total_cents <> 15515 then
    raise exception 'wrong amounts: %', r;
  end if;
  if r.price_cents <> public.quote_price('standard', 3, 2) then raise exception 'quote and charge drifted'; end if;
  select * into stored from public.bookings where id = r.booking_id;
  if stored.price_cents <> 14500 or stored.commission_cents <> 1885 or stored.status <> 'requested'
     or stored.customer_id <> '11111111-1111-1111-1111-111111111111' or stored.pro_id is not null then
    raise exception 'stored row is wrong: %', stored;
  end if;
  -- With an active add-on (2500 more). Duplicates are not double-counted.
  select * into r from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '1 day', array['inside_fridge', 'inside_fridge']);
  if r.price_cents <> 17000 then raise exception 'add-on price wrong: %', r.price_cents; end if;
end $$;
-- Bad input: unknown or inactive service or add-on, past date, date too far ahead.
select pg_temp.throws($q$select * from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'nope', now() + interval '1 day')$q$, '22023');
select pg_temp.throws($q$select * from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'deep', now() + interval '1 day')$q$, '22023');
select pg_temp.throws($q$select * from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '1 day', array['oven'])$q$, '22023');
select pg_temp.throws($q$select * from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() - interval '1 day')$q$, '22023');
select pg_temp.throws($q$select * from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '2 years')$q$, '22023');
-- A non-owner of the property is refused, with the same error as a property that does not exist.
select pg_temp.throws($q$select * from public.create_booking('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'standard', now() + interval '1 day')$q$, 'P0002');
select pg_temp.throws($q$select * from public.create_booking('99999999-9999-9999-9999-999999999999', 'standard', now() + interval '1 day')$q$, 'P0002');
rollback;

-- Customer B cannot book A's property, and sees only their own booking.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select pg_temp.throws($q$select * from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '1 day')$q$, 'P0002');
do $$ begin
  if (select count(*) from public.bookings) <> 1 then raise exception 'B should see 1 booking'; end if;
end $$;
rollback;

-- Pro P (assigned): moves the job through the allowed transitions only.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
do $$ begin
  if (select count(*) from public.bookings) <> 4 then raise exception 'P should see the 4 assigned bookings'; end if;
end $$;
select pg_temp.throws($q$update public.bookings set status = 'accepted'$q$, '42501');   -- no direct update
select pg_temp.throws($q$update public.bookings set price_cents = 99999$q$, '42501');
-- A requested booking cannot be started before it is accepted.
select pg_temp.throws($q$select public.start_job('c0000000-0000-0000-0000-000000000001')$q$, '55000');
do $$ begin
  if public.accept_job('c0000000-0000-0000-0000-000000000001') <> 'accepted' then raise exception 'accept failed'; end if;
end $$;
select pg_temp.throws($q$select public.accept_job('c0000000-0000-0000-0000-000000000001')$q$, '55000');   -- not twice
do $$ begin
  if public.start_job('c0000000-0000-0000-0000-000000000001') <> 'in_progress' then raise exception 'start failed'; end if;
end $$;
select pg_temp.throws($q$select public.start_job('c0000000-0000-0000-0000-000000000001')$q$, '55000');
select pg_temp.throws($q$select public.accept_job('c0000000-0000-0000-0000-000000000001')$q$, '55000');   -- no move backwards
-- The pro cannot accept or start a cancelled booking; it stays cancelled.
select pg_temp.throws($q$select public.accept_job('c0000000-0000-0000-0000-000000000002')$q$, '55000');
select pg_temp.throws($q$select public.start_job('c0000000-0000-0000-0000-000000000002')$q$, '55000');
do $$ begin
  if (select status from public.bookings where id = 'c0000000-0000-0000-0000-000000000002') <> 'cancelled' then
    raise exception 'a cancelled booking must stay cancelled';
  end if;
end $$;
-- B's booking is not assigned to P.
select pg_temp.throws($q$select public.accept_job('c0000000-0000-0000-0000-000000000003')$q$, 'P0002');
rollback;

-- Pro Q (not assigned) and the customer cannot move someone else's booking.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated"}';
select pg_temp.throws($q$select public.accept_job('c0000000-0000-0000-0000-000000000001')$q$, 'P0002');
select pg_temp.throws($q$select * from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '1 day')$q$, 'P0002');
do $$ begin
  if (select count(*) from public.bookings) <> 0 then raise exception 'Q should see nothing'; end if;
end $$;
rollback;
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select pg_temp.throws($q$select public.start_job('c0000000-0000-0000-0000-000000000001')$q$, 'P0002');
rollback;

-- cancel_booking: only the booking's customer, only while requested or accepted.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
do $$ begin
  if public.cancel_booking('c0000000-0000-0000-0000-000000000001') <> 'cancelled' then raise exception 'cancel of requested failed'; end if;
  if public.cancel_booking('c0000000-0000-0000-0000-000000000004') <> 'cancelled' then raise exception 'cancel of accepted failed'; end if;
  if (select count(*) from public.bookings where status = 'cancelled') <> 3 then raise exception 'expected 3 cancelled bookings'; end if;
end $$;
select pg_temp.throws($q$select public.cancel_booking('c0000000-0000-0000-0000-000000000001')$q$, '55000');   -- not twice
select pg_temp.throws($q$select public.cancel_booking('c0000000-0000-0000-0000-000000000002')$q$, '55000');   -- already cancelled
select pg_temp.throws($q$select public.cancel_booking('c0000000-0000-0000-0000-000000000005')$q$, '55000');   -- in progress: too late
select pg_temp.throws($q$select public.cancel_booking('c0000000-0000-0000-0000-000000000003')$q$, 'P0002');   -- B's booking
select pg_temp.throws($q$select public.cancel_booking('99999999-9999-9999-9999-999999999999')$q$, 'P0002');   -- no such booking
select pg_temp.throws($q$update public.bookings set status = 'cancelled'$q$, '42501');                          -- still no direct write
do $$ begin
  if (select status from public.bookings where id = 'c0000000-0000-0000-0000-000000000005') <> 'in_progress' then
    raise exception 'an in-progress booking must not be cancelled';
  end if;
end $$;
rollback;
-- The assigned pro, another customer and another pro cannot cancel: the same not_found as a missing booking.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select pg_temp.throws($q$select public.cancel_booking('c0000000-0000-0000-0000-000000000001')$q$, 'P0002');
rollback;
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select pg_temp.throws($q$select public.cancel_booking('c0000000-0000-0000-0000-000000000001')$q$, 'P0002');
do $$ begin
  if public.cancel_booking('c0000000-0000-0000-0000-000000000003') <> 'cancelled' then raise exception 'B should cancel own booking'; end if;
end $$;
rollback;
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated"}';
select pg_temp.throws($q$select public.cancel_booking('c0000000-0000-0000-0000-000000000001')$q$, 'P0002');
rollback;

-- A token with no sub (auth.uid() null) is refused inside the RPCs.
begin;
set local role authenticated;
set local request.jwt.claims = '{"role":"authenticated"}';
select pg_temp.throws($q$select * from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '1 day')$q$, '28000');
select pg_temp.throws($q$select public.accept_job('c0000000-0000-0000-0000-000000000001')$q$, '28000');
select pg_temp.throws($q$select public.cancel_booking('c0000000-0000-0000-0000-000000000001')$q$, '28000');
rollback;

-- anon: no table grant on bookings, no execute on the RPCs, but may read active prices and quote.
begin;
set local role anon;
select pg_temp.throws($q$select 1 from public.bookings$q$, '42501');
select pg_temp.throws($q$insert into public.bookings (customer_id) values ('11111111-1111-1111-1111-111111111111')$q$, '42501');
select pg_temp.throws($q$select * from public.create_booking('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'standard', now() + interval '1 day')$q$, '42501');
select pg_temp.throws($q$select public.accept_job('c0000000-0000-0000-0000-000000000001')$q$, '42501');
select pg_temp.throws($q$select public.start_job('c0000000-0000-0000-0000-000000000001')$q$, '42501');
select pg_temp.throws($q$select public.cancel_booking('c0000000-0000-0000-0000-000000000001')$q$, '42501');
select pg_temp.throws($q$update public.service_prices set base_cents = 1$q$, '42501');
do $$ begin
  if (select count(*) from public.service_prices) <> 2 then raise exception 'anon should see the 2 active prices'; end if;
  if public.quote_price('standard', 3, 2) <> 14500 then raise exception 'anon quote wrong'; end if;
  if public.quote_price('deep', 3, 2) is not null then raise exception 'inactive service must not quote'; end if;
end $$;
rollback;

\o
select 'ALL RLS TESTS PASSED' as result;
