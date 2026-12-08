-- Tests for 01-bookings-rls.sql. Each check raises an exception on failure.
-- In the real repo these are pgTAP tests run with `supabase test db`.
-- There is no secret key / service_role: test data is seeded as the database owner.
\set ON_ERROR_STOP on
insert into auth.users (id) values
  ('11111111-1111-1111-1111-111111111111'),  -- customer A
  ('22222222-2222-2222-2222-222222222222'),  -- customer B
  ('33333333-3333-3333-3333-333333333333');  -- pro P

insert into public.bookings (customer_id, pro_id, price_cents) values
  ('11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 17500),
  ('22222222-2222-2222-2222-222222222222', null, 9000);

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
-- A cannot move their booking forward (only the pro can accept)...
do $$ begin
  begin
    update public.bookings set status = 'accepted' where customer_id = '11111111-1111-1111-1111-111111111111';
    raise exception 'customer must not accept';
  exception when insufficient_privilege then null; -- with check fails
  end;
end $$;
-- ...nor change the price (no column grant).
do $$ begin
  begin
    update public.bookings set price_cents = 1;
    raise exception 'customer must not change price';
  exception when insufficient_privilege then null; -- permission denied for column price_cents
  end;
end $$;
-- A cannot cancel B's booking: B's row is invisible, so 0 rows change (the API would answer 200 with []).
do $$ declare n int; begin
  update public.bookings set status = 'cancelled' where customer_id = '22222222-2222-2222-2222-222222222222';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'A must not cancel B booking'; end if;
end $$;
-- A can cancel their own requested booking.
do $$ declare n int; begin
  update public.bookings set status = 'cancelled' where customer_id = '11111111-1111-1111-1111-111111111111' and status = 'requested';
  get diagnostics n = row_count;
  if n <> 2 then raise exception 'A should cancel their 2 requested bookings, got %', n; end if;
end $$;
-- A cancelled booking cannot be cancelled again or reopened.
do $$ declare n int; begin
  update public.bookings set status = 'cancelled' where customer_id = '11111111-1111-1111-1111-111111111111';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'cancelled bookings must be frozen for the customer'; end if;
end $$;
rollback;

-- Pro P sees the assigned booking and can accept it, but not mark it disputed or change the price.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
update public.bookings set status = 'accepted';
do $$ begin
  if (select count(*) from public.bookings where status = 'accepted') <> 1 then raise exception 'pro should accept 1'; end if;
end $$;
do $$ begin
  begin
    update public.bookings set status = 'disputed';
    raise exception 'pro must not set disputed';
  exception when insufficient_privilege then null;
  end;
end $$;
do $$ begin
  begin
    update public.bookings set price_cents = 99999;
    raise exception 'pro must not change price';
  exception when insufficient_privilege then null;
  end;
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
