-- Phase 1: the abuse limits in SQL (docs/03 section 5.3, finding M4): the cap of 3 open unpaid bookings,
-- the 30-minute release of stale holds, the 10 add-on cap.
begin;
select plan(16);

-- These are the payments-ON rules (cap of 3, 30-minute release). The flag defaults to off (D11), so turn it on here.
-- The payments-off rules are proved in 08_booking_expiry.test.sql.
update private.feature_flags set enabled = true where name = 'payments_enabled';

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'a@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'b@example.test');
insert into public.properties (id, owner_id, beds, baths) values
  ('a0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 3, 2),
  ('b0000000-0000-0000-0000-00000000000b', '22222222-2222-2222-2222-222222222222', 1, 1);
-- B already holds an old unpaid booking (older than 30 minutes). A's calls must never touch it.
insert into public.bookings (id, customer_id, property_id, service, scheduled_at, price_cents, booking_fee_cents, commission_cents, created_at) values
  ('c0000000-0000-0000-0000-0000000000b1', '22222222-2222-2222-2222-222222222222', 'b0000000-0000-0000-0000-00000000000b',
   'standard', now() + interval '20 days', 11500, 805, 1495, now() - interval '3 hours');

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '1 day')$$, 'open booking 1');
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '2 days')$$, 'open booking 2');
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '3 days')$$, 'open booking 3');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '4 days')$$,
  null, 'open_booking_limit', 'a fourth open unpaid booking fails with open_booking_limit');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '1 day')$$,
  null, 'open_booking_limit', 'at the cap, the cap answers before the slot check');
reset role;

-- Move the oldest unpaid booking back 31 minutes: it no longer counts, and its slot is free again.
update public.bookings set created_at = now() - interval '31 minutes'
 where customer_id = '11111111-1111-1111-1111-111111111111' and scheduled_at = (select min(scheduled_at) from public.bookings
   where customer_id = '11111111-1111-1111-1111-111111111111');
-- Move the second one back too, but mark it paid: a secured booking is never released and never counts.
update public.bookings set created_at = now() - interval '45 minutes', payment_secured_at = now() - interval '40 minutes'
 where customer_id = '11111111-1111-1111-1111-111111111111' and scheduled_at = (select min(scheduled_at) from public.bookings
   where customer_id = '11111111-1111-1111-1111-111111111111' and payment_secured_at is null and created_at > now() - interval '1 minute');

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '4 days')$$,
  'after the oldest unpaid booking passes 30 minutes, a new booking succeeds');
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '1 day')$$,
  'the expired booking''s slot can be booked again');
reset role;

select is((select count(*) from public.bookings where customer_id = '11111111-1111-1111-1111-111111111111' and status = 'expired'), 1::bigint,
  'exactly the one stale unpaid booking became expired');
select is((select count(*) from public.bookings where customer_id = '11111111-1111-1111-1111-111111111111'
             and payment_secured_at is not null and status = 'requested'), 1::bigint,
  'the old but secured booking stays requested (never released)');
select is((select count(*) from private.booking_events where action = 'expire_stale_hold'), 1::bigint,
  'the release wrote one audit row');
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000b1'), 'requested',
  'another user''s stale booking is not touched by A''s call');

-- Per user: B can still book while A is at the cap.
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '8 days')$$,
  null, 'open_booking_limit', 'A is at the cap again (3 open unpaid; the secured one does not count)');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '8 days')$$,
  'the cap is per user: B can book (and B''s own stale booking is released)');
reset role;
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000b1'), 'expired',
  'B''s own stale booking was released by B''s call');

-- Add-on cap in both entry points.
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select throws_ok($$select * from public.create_booking('b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '9 days',
    array['a1','a2','a3','a4','a5','a6','a7','a8','a9','a10','a11'])$$, '22023', 'invalid_input', '11 add-ons fail in create_booking');
select throws_ok($$select * from public.quote_price('standard', 1, 1, array['a1','a2','a3','a4','a5','a6','a7','a8','a9','a10','a11'])$$,
  '22023', 'invalid_input', '11 add-ons fail in quote_price');
reset role;

select * from finish();
rollback;
