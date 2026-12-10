-- Phase 1: bookings and reviews (grants, RLS), quote_price and create_booking.
begin;
select plan(64);

-- Fixtures as the database owner. A = customer, B = stranger customer, P = assigned pro, Q = other pro.
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'a@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'b@example.test'),
  ('33333333-3333-3333-3333-333333333333', 'p@example.test'),
  ('44444444-4444-4444-4444-444444444444', 'q@example.test');
update public.profiles set role = 'pro' where id in ('33333333-3333-3333-3333-333333333333', '44444444-4444-4444-4444-444444444444');
insert into public.pros (id, active, background_check_status) values   -- R3: active needs a passed check
  ('33333333-3333-3333-3333-333333333333', true, 'passed'), ('44444444-4444-4444-4444-444444444444', true, 'passed');
insert into public.properties (id, owner_id, beds, baths) values
  ('a0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 3, 2),
  ('b0000000-0000-0000-0000-00000000000b', '22222222-2222-2222-2222-222222222222', 1, 1);
insert into public.properties (id, owner_id, beds, baths) values   -- a property with no size recorded
  ('a1000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', null, null);
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents) values
  ('c0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333',
   'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '10 days', 'accepted', 15500, 1085, 2015),
  ('c0000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', null,
   'b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '11 days', 'requested', 11500, 805, 1495);
insert into public.reviews (booking_id, rating, body) values ('c0000000-0000-0000-0000-000000000001', 5, 'great');

-- ---------------------------------------------------------------- grants (the structure, before any role switch)
select ok(not has_table_privilege('authenticated', 'public.bookings', 'insert')
      and not has_table_privilege('authenticated', 'public.bookings', 'update')
      and not has_table_privilege('authenticated', 'public.bookings', 'delete')
      and has_table_privilege('authenticated', 'public.bookings', 'select'),
  'authenticated has SELECT only on bookings');
select is((select count(*) from information_schema.columns
           where table_schema = 'public' and table_name = 'bookings'
             and (has_column_privilege('authenticated', 'public.bookings', column_name, 'update')
               or has_column_privilege('authenticated', 'public.bookings', column_name, 'insert')
               or has_column_privilege('anon', 'public.bookings', column_name, 'select'))), 0::bigint,
  'no column of bookings (price, fee, status, payment columns, ...) is writable by authenticated or readable by anon');
select is((select count(*) from information_schema.columns
           where table_schema = 'public' and table_name = 'reviews'
             and (has_column_privilege('authenticated', 'public.reviews', column_name, 'update')
               or has_column_privilege('authenticated', 'public.reviews', column_name, 'insert'))), 0::bigint,
  'no column of reviews is writable by authenticated');
select has_column('public', 'bookings', 'payment_status', 'the ADR 0002 8.1 payment_status column exists');
select has_column('public', 'bookings', 'total_cents', 'total_cents exists');
select is((select total_cents from public.bookings where id = 'c0000000-0000-0000-0000-000000000001'), 16585,
  'total_cents is price_cents + booking_fee_cents');
select is((select payment_status from public.bookings where id = 'c0000000-0000-0000-0000-000000000001'), 'unpaid',
  'payment_status defaults to unpaid');

-- ---------------------------------------------------------------- customer A
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select is((select count(*) from public.bookings), 1::bigint, 'the customer sees only their own bookings');
select throws_ok($$insert into public.bookings (customer_id, property_id, service, scheduled_at, price_cents, booking_fee_cents, commission_cents)
  values ('11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '1 day', 1, 0, 0)$$,
  '42501', null, 'a direct insert into bookings fails, whatever price it carries');
select throws_ok($$update public.bookings set price_cents = 1$$, '42501', null, 'a direct update of price_cents fails');
select throws_ok($$update public.bookings set status = 'cancelled'$$, '42501', null, 'a direct update of status fails');
select throws_ok($$update public.bookings set payment_status = 'secured'$$, '42501', null, 'a direct update of payment_status fails');
select throws_ok($$update public.bookings set payment_secured_at = now()$$, '42501', null, 'a direct update of payment_secured_at fails');
select throws_ok($$delete from public.bookings$$, '42501', null, 'a direct delete fails');
select is((select count(*) from public.reviews), 1::bigint, 'a booking party reads the review');
select throws_ok($$insert into public.reviews (booking_id, rating) values ('c0000000-0000-0000-0000-000000000002', 5)$$,
  '42501', null, 'a customer cannot write a review directly');
select throws_ok($$update public.reviews set rating = 1$$, '42501', null, 'a customer cannot edit a review');
reset role;

-- ---------------------------------------------------------------- the assigned pro P, stranger B, other pro Q, anon
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select is((select id from public.bookings), 'c0000000-0000-0000-0000-000000000001'::uuid, 'the assigned pro sees their booking');
select throws_ok($$update public.bookings set status = 'accepted'$$, '42501', null, 'the pro cannot update status directly');
select throws_ok($$update public.bookings set price_cents = 99999$$, '42501', null, 'the pro cannot update price directly');
select is((select count(*) from public.reviews), 1::bigint, 'the assigned pro reads the review');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select is((select id from public.bookings), 'c0000000-0000-0000-0000-000000000002'::uuid,
  'a stranger sees only their own booking, never A''s');
select is((select count(*) from public.reviews), 0::bigint, 'a stranger cannot read the review');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated"}';
select is((select count(*) from public.bookings), 0::bigint, 'an unassigned pro sees no bookings');
select is((select count(*) from public.reviews), 0::bigint, 'an unassigned pro sees no reviews');
reset role;
set local role anon;
select throws_ok($$select 1 from public.bookings$$, '42501', null, 'anon cannot read bookings');
select throws_ok($$select 1 from public.reviews$$, '42501', null, 'anon cannot read reviews');
select throws_ok($$insert into public.bookings (customer_id) values ('11111111-1111-1111-1111-111111111111')$$, '42501', null,
  'anon cannot insert bookings');
reset role;

-- ---------------------------------------------------------------- quote_price
-- standard: 9000 + 3 beds * 1500 + 2 baths * 1000 = 15500; fee 7% = 1085; total 16585 (TEST prices).
select results_eq($$select * from public.quote_price('standard', 3, 2)$$, $$values (15500, 1085, 16585)$$,
  'quote_price: base + beds + baths, 7% fee, total (as the owner)');
select results_eq($$select * from public.quote_price('standard', 3, 1.5, array['inside_fridge','inside_oven'])$$,
  $$values (21000, 1470, 22470)$$,
  'quote_price: half baths round up, add-ons are summed') ;
set local role anon;
select results_eq($$select price_cents from public.quote_price('standard', 3, 2)$$, $$values (15500)$$,
  'anon can quote (security invoker, reads only active prices)');
select throws_ok($$select * from public.quote_price('laundry_nope', 3, 2)$$, '22023', 'invalid_input', 'unknown service is refused');
select throws_ok($$select * from public.quote_price('standard', 3, 2, array['laundry'])$$, '22023', 'invalid_input',
  'an inactive add-on is refused');
reset role;
select results_eq($$select count(*)::int from public.quote_price('standard', 0, 0)$$, $$values (1)$$,
  'zero size quotes the base price');
-- The 5 dollar minimum fee, with a cheap service.
update public.service_prices set price_cents = 1000, per_bed_cents = 0, per_bath_cents = 0 where code = 'standard';
select results_eq($$select booking_fee_cents from public.quote_price('standard', 1, 1)$$, $$values (500)$$,
  'the booking fee has a 500 cent minimum');
update public.service_prices set price_cents = 9000, per_bed_cents = 1500, per_bath_cents = 1000 where code = 'standard';
update public.service_prices set active = false where code = 'deep';
select throws_ok($$select * from public.quote_price('deep', 2, 2)$$, '22023', 'invalid_input', 'an inactive service is refused');
select throws_ok($$select * from public.quote_price('standard', 3, 2, array['nope'])$$, '22023', 'invalid_input', 'an unknown add-on is refused');
select throws_ok($$select * from public.quote_price('standard', 3, 2, array['inside_fridge','inside_fridge'])$$, '22023', 'invalid_input',
  'duplicate add-ons are refused');
select throws_ok($$select * from public.quote_price('standard', 3, 2, array['a','b','c','d','e','f','g','h','i','j','k'])$$,
  '22023', 'invalid_input', '11 add-ons are refused');
select lives_ok($$select * from public.quote_price('standard', 3, 2, array['inside_fridge','inside_oven','interior_windows'])$$,
  'a few valid add-ons are fine');
select throws_ok($$select * from public.quote_price('standard', null, 2)$$, '22023', 'invalid_input', 'a missing size is refused');
select throws_ok($$select * from public.quote_price('standard', 21, 2)$$, '22023', 'invalid_input', 'an absurd size is refused');

-- ---------------------------------------------------------------- create_booking
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select results_eq($$select price_cents, booking_fee_cents, total_cents from public.create_booking(
    'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '1 day')$$,
  $$select price_cents, booking_fee_cents, total_cents from public.quote_price('standard', 3, 2)$$,
  'create_booking returns exactly what quote_price returns for the same inputs');
select results_eq($$select customer_id, pro_id, status, price_cents, booking_fee_cents, commission_cents, total_cents, payment_status, payment_secured_at, addons
    from public.bookings where scheduled_at < now() + interval '2 days'$$,
  $$values ('11111111-1111-1111-1111-111111111111'::uuid, null::uuid, 'requested', 15500, 1085, 2015, 16585, 'unpaid', null::timestamptz, '{}'::text[])$$,
  'the stored row: caller as customer, no pro, requested, unpaid, SQL-computed money, 13% commission');
select results_eq($$select price_cents from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard',
    now() + interval '2 days', array['inside_fridge', 'inside_oven'])$$, $$values (21000)$$,
  'add-ons are added to the price');
select is((select addons from public.bookings where scheduled_at between now() + interval '47 hours' and now() + interval '49 hours'),
  array['inside_fridge', 'inside_oven'], 'the add-ons are stored');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '1 day')$$,
  null, 'slot_unavailable', 'the same property and time cannot be booked twice');
select throws_ok($$select * from public.create_booking(p_property_id => 'a0000000-0000-0000-0000-00000000000a',
    p_service => 'standard', p_scheduled_at => now() + interval '5 days', p_price_cents => 1)$$, '42883', null,
  'there is no way to pass a price to create_booking');
select throws_ok($$select * from public.create_booking('b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '5 days')$$,
  'P0002', 'not_found', 'another user''s property is refused as not_found');
select throws_ok($$select * from public.create_booking('99999999-9999-9999-9999-999999999999', 'standard', now() + interval '5 days')$$,
  'P0002', 'not_found', 'a missing property gives the same not_found (nothing leaks)');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'nope', now() + interval '5 days')$$,
  '22023', 'invalid_input', 'an unknown service is refused');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'deep', now() + interval '5 days')$$,
  '22023', 'invalid_input', 'an inactive service is refused');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '5 days', array['laundry'])$$,
  '22023', 'invalid_input', 'an inactive add-on is refused');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '5 days', array['x','x'])$$,
  '22023', 'invalid_input', 'duplicate add-ons are refused');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '5 days',
    array['a','b','c','d','e','f','g','h','i','j','k'])$$, '22023', 'invalid_input', '11 add-ons are refused');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() - interval '1 day')$$,
  '22023', 'invalid_input', 'a time in the past is refused');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '2 years')$$,
  '22023', 'invalid_input', 'a time more than a year ahead is refused');
select throws_ok($$select * from public.create_booking('a1000000-0000-0000-0000-00000000000a', 'standard', now() + interval '5 days')$$,
  '22023', 'invalid_input', 'a property with no recorded size is refused');
reset role;
select is((select count(*) from private.booking_events where action = 'create_booking'), 2::bigint,
  'each created booking wrote one audit row');
-- Changing a price row changes the next booking.
update public.service_prices set price_cents = 10000 where code = 'standard';
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select results_eq($$select price_cents from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '6 days')$$,
  $$values (16500)$$, 'changing a service_prices row changes the next booking');
reset role;

-- Stranger B and the pro cannot book A's property; anon and token-without-sub cannot call it.
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '7 days')$$,
  'P0002', 'not_found', 'a stranger cannot book A''s property');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '7 days')$$,
  'P0002', 'not_found', 'a pro cannot book a property they do not own');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"role":"authenticated"}';
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '7 days')$$,
  '28000', 'not_authenticated', 'a token with no sub is refused inside the RPC');
reset role;
set local role anon;
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '7 days')$$,
  '42501', null, 'anon cannot execute create_booking');
reset role;

select * from finish();
rollback;
