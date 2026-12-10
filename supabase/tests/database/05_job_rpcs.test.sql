-- Phase 1: accept_job, start_job, cancel_booking. Roles: anon, customer (owner), stranger, assigned pro, other pro.
begin;
select plan(45);

-- A = customer, B = stranger customer, P = assigned pro, Q = other pro, R = a profile with role 'user' that someone
-- wrongly assigned as a pro (the role check must still refuse it).
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'a@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'b@example.test'),
  ('33333333-3333-3333-3333-333333333333', 'p@example.test'),
  ('44444444-4444-4444-4444-444444444444', 'q@example.test'),
  ('55555555-5555-5555-5555-555555555555', 'r@example.test');
update public.profiles set role = 'pro' where id in ('33333333-3333-3333-3333-333333333333', '44444444-4444-4444-4444-444444444444');
insert into public.pros (id, active, background_check_status) values   -- R3: active needs a passed check
  ('33333333-3333-3333-3333-333333333333', true, 'passed'), ('44444444-4444-4444-4444-444444444444', true, 'passed'),
  ('55555555-5555-5555-5555-555555555555', true, 'passed');
insert into public.properties (id, owner_id, beds, baths) values
  ('a0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 3, 2),
  ('b0000000-0000-0000-0000-00000000000b', '22222222-2222-2222-2222-222222222222', 1, 1);
-- 1 requested (P), 2 cancelled (P), 3 requested for B (no pro), 4 accepted (P), 5 in_progress (P), 6 expired (P),
-- 7 requested for R (role user), 8 secured and inside 24 h (accepted, P), 9 secured and 5 days away (accepted, P)
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, payment_secured_at) values
  ('c0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '1 hour',  'requested',   14500, 1015, 1885, null),
  ('c0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '3 days',  'cancelled',   14500, 1015, 1885, null),
  ('c0000000-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', null,                                   'b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '4 days',  'requested',    9500,  665, 1235, null),
  ('c0000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '5 days',  'accepted',    14500, 1015, 1885, null),
  ('c0000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '6 days',  'in_progress', 14500, 1015, 1885, null),
  ('c0000000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '7 days',  'expired',     14500, 1015, 1885, null),
  ('c0000000-0000-0000-0000-000000000007', '22222222-2222-2222-2222-222222222222', '55555555-5555-5555-5555-555555555555', 'b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '8 days',  'requested',    9500,  665, 1235, null),
  ('c0000000-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '10 hours','accepted',   14500, 1015, 1885, now() - interval '1 day'),
  ('c0000000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '9 days',  'accepted',    14500, 1015, 1885, now() - interval '1 day');

-- ---------------------------------------------------------------- the assigned pro P
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select throws_ok($$select public.start_job('c0000000-0000-0000-0000-000000000001')$$, '55000', 'invalid_transition',
  'a requested booking cannot be started before it is accepted');
select is(public.accept_job('c0000000-0000-0000-0000-000000000001'), 'accepted', 'the assigned pro accepts a requested booking');
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000001')$$, '55000', 'invalid_transition', 'accept is not repeatable');
select is(public.start_job('c0000000-0000-0000-0000-000000000001'), 'in_progress', 'the assigned pro starts an accepted booking');
select throws_ok($$select public.start_job('c0000000-0000-0000-0000-000000000001')$$, '55000', 'invalid_transition', 'start is not repeatable');
select throws_ok($$select public.start_job('c0000000-0000-0000-0000-000000000004')$$, 'P0001', 'outside_job_window',
  'start_job refuses an accepted job whose start is 5 days away (outside the start window)');
select throws_ok($$select public.start_job('c0000000-0000-0000-0000-000000000008')$$, 'P0001', 'outside_job_window',
  'start_job refuses an accepted job that starts in 10 hours (more than 2 hours early)');
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000001')$$, '55000', 'invalid_transition', 'no move backwards');
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000002')$$, '55000', 'invalid_transition', 'a cancelled booking cannot be accepted');
select throws_ok($$select public.start_job('c0000000-0000-0000-0000-000000000002')$$, '55000', 'invalid_transition', 'a cancelled booking cannot be started');
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000006')$$, '55000', 'invalid_transition', 'an expired booking cannot be accepted');
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000003')$$, 'P0002', 'not_found',
  'a booking that is not assigned to this pro is not_found');
select throws_ok($$select public.accept_job('99999999-9999-9999-9999-999999999999')$$, 'P0002', 'not_found', 'a missing booking is not_found');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000004')$$, 'P0002', 'not_found',
  'the assigned pro cannot cancel (cancel is the customer''s action)');
select throws_ok($$update public.bookings set status = 'accepted'$$, '42501', null, 'no direct status update for the pro');
reset role;

-- ---------------------------------------------------------------- strangers and wrong roles
set local role authenticated;
set local request.jwt.claims = '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated"}';
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000004')$$, 'P0002', 'not_found', 'another pro cannot accept');
select throws_ok($$select public.start_job('c0000000-0000-0000-0000-000000000004')$$, 'P0002', 'not_found', 'another pro cannot start');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000004')$$, 'P0002', 'not_found', 'another pro cannot cancel');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000004')$$, '42501', 'forbidden',
  'the customer (role user) cannot accept: wrong role');
select throws_ok($$select public.start_job('c0000000-0000-0000-0000-000000000004')$$, '42501', 'forbidden', 'the customer cannot start: wrong role');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"55555555-5555-5555-5555-555555555555","role":"authenticated"}';
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000007')$$, '42501', 'forbidden',
  'a user who is assigned but has role user is refused (the role check is real)');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"role":"authenticated"}';
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000004')$$, '28000', 'not_authenticated', 'accept: a token with no sub is refused');
select throws_ok($$select public.start_job('c0000000-0000-0000-0000-000000000004')$$, '28000', 'not_authenticated', 'start: a token with no sub is refused');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000004')$$, '28000', 'not_authenticated', 'cancel: a token with no sub is refused');
reset role;
set local role anon;
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-000000000004')$$, '42501', null, 'anon cannot execute accept_job');
select throws_ok($$select public.start_job('c0000000-0000-0000-0000-000000000004')$$, '42501', null, 'anon cannot execute start_job');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000004')$$, '42501', null, 'anon cannot execute cancel_booking');
reset role;
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-000000000002'), 'cancelled',
  'a cancelled booking stayed cancelled through every attempt');

-- ---------------------------------------------------------------- cancel_booking (customer A)
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select is(public.cancel_booking('c0000000-0000-0000-0000-000000000004'), 'cancelled', 'the customer cancels an accepted booking');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000004')$$, '55000', 'invalid_transition', 'cancel is not repeatable');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000002')$$, '55000', 'invalid_transition', 'an already cancelled booking stays cancelled');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000005')$$, '55000', 'invalid_transition', 'an in-progress booking is too late to cancel');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000006')$$, '55000', 'invalid_transition', 'an expired booking cannot be cancelled');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000003')$$, 'P0002', 'not_found', 'the customer cannot cancel someone else''s booking');
select throws_ok($$select public.cancel_booking('99999999-9999-9999-9999-999999999999')$$, 'P0002', 'not_found', 'a missing booking is not_found');
select throws_ok($$select public.cancel_booking('c0000000-0000-0000-0000-000000000008')$$, null, 'fee_applies',
  'a secured booking inside 24 hours is refused with fee_applies (follow-up N2)');
select is(public.cancel_booking('c0000000-0000-0000-0000-000000000009'), 'cancelled', 'a secured booking more than 24 hours away can be cancelled');
select throws_ok($$update public.bookings set status = 'cancelled'$$, '42501', null, 'still no direct write');
reset role;
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-000000000005'), 'in_progress',
  'an in-progress booking was not cancelled');
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-000000000008'), 'accepted',
  'the refused late cancel changed nothing');

-- A stranger cancels B's booking? No: B (the customer) can; A cannot.
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select is(public.cancel_booking('c0000000-0000-0000-0000-000000000003'), 'cancelled', 'customer B cancels their own requested booking');
reset role;

-- The audit trail: accept, start, and 3 cancels so far (A x2, B x1).
select is((select count(*) from private.booking_events where action in ('accept_job', 'start_job')), 2::bigint,
  'accept and start each wrote one audit row');
select is((select count(*) from private.booking_events where action = 'cancel_booking'), 3::bigint, 'each cancel wrote one audit row');
select is((select string_agg(from_status || '>' || to_status, ',' order by id) from private.booking_events where action in ('accept_job', 'start_job')),
  'requested>accepted,accepted>in_progress', 'the audit rows record the old and new status');

-- A cancelled booking frees its slot (the slot index ignores cancelled rows).
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '5 days')$$,
  'a new booking can take the exact slot of a cancelled one (booking 4 was cancelled at that time)');
reset role;

select * from finish();
rollback;
