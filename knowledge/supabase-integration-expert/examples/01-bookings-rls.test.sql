-- Tests for 01-bookings-rls.sql. Each check raises an exception on failure.
-- In the real repo these are pgTAP tests run with `supabase test db`.
\set ON_ERROR_STOP on
insert into auth.users (id) values
  ('11111111-1111-1111-1111-111111111111'),  -- customer A
  ('22222222-2222-2222-2222-222222222222'),  -- customer B
  ('33333333-3333-3333-3333-333333333333');  -- pro P

-- Seed as service_role (bypasses RLS, like the secret key in a Netlify Function).
set role service_role;
insert into public.bookings (customer_id, pro_id, price_cents) values
  ('11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 17500),
  ('22222222-2222-2222-2222-222222222222', null, 9000);
reset role;

-- Customer A sees only their booking.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
do $$ begin
  if (select count(*) from public.bookings) <> 1 then raise exception 'A should see 1 booking'; end if;
end $$;
-- A can create a booking for themself...
insert into public.bookings (customer_id, price_cents) values ('11111111-1111-1111-1111-111111111111', 12000);
-- ...but not for B.
do $$ begin
  begin
    insert into public.bookings (customer_id, price_cents) values ('22222222-2222-2222-2222-222222222222', 12000);
    raise exception 'insert for another user should fail';
  exception when insufficient_privilege then null; -- new row violates row-level security policy
  end;
end $$;
-- A cannot confirm (update) their own booking: only the pro can.
update public.bookings set status = 'confirmed';
do $$ begin
  if exists (select 1 from public.bookings where status = 'confirmed') then raise exception 'customer must not update'; end if;
end $$;
rollback;

-- Pro P sees the assigned booking and can confirm it.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
update public.bookings set status = 'confirmed';
do $$ begin
  if (select count(*) from public.bookings where status = 'confirmed') <> 1 then raise exception 'pro should confirm 1'; end if;
end $$;
rollback;

-- anon sees nothing (no grant at all).
begin;
set local role anon;
do $$ begin
  begin
    perform 1 from public.bookings;
    raise exception 'anon should be denied';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;

select 'ALL RLS TESTS PASSED' as result;
