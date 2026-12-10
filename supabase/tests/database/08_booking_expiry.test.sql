-- D11 (docs/specs/booking-expiry.md): the payments flag, who can change it, what it changes in create_booking
-- (release rule, cap) and accept_job (L-c), and the go-live script. Adapted from Penny's drafts (271 assertions in a
-- scratchpad copy) with two changes: file names, and the payments-off cap now counts 'requested' plus 'accepted'
-- (not yet started) jobs (Marco's change, lead still to confirm). The payments-ON cap of 3 and the 30-minute release
-- are also proved by 04_booking_limits.test.sql, which turns the flag on.
begin;
select plan(61);

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'a@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'b@example.test'),
  ('33333333-3333-3333-3333-333333333333', 'p@example.test'),
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'd@example.test');
update public.profiles set role = 'pro' where id = '33333333-3333-3333-3333-333333333333';
-- The pro passes the trust rules (payout enabled, serves 33101, offers 'standard') because accept_job re-runs them
-- while payments are on (step 6b); the property is in 33101 for the same reason.
insert into public.pros (id, active, background_check_status, payout_status, service_zips)
  values ('33333333-3333-3333-3333-333333333333', true, 'passed', 'enabled', '{33101}');
insert into public.pro_services (pro_id, service) values ('33333333-3333-3333-3333-333333333333', 'standard');
insert into public.properties (id, owner_id, zip, beds, baths) values
  ('a0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', '33101', 3, 2),
  ('b0000000-0000-0000-0000-00000000000b', '22222222-2222-2222-2222-222222222222', '33101', 1, 1),
  ('d0000000-0000-0000-0000-00000000000d', 'dddddddd-dddd-dddd-dddd-dddddddddddd', '33101', 3, 2);

-- ------------------------------------------------------------------ the go-live script (docs/specs section 7), flag still off
-- Keep the block between "script start" and "script end" identical to the spec (the one place the same SQL exists twice).
insert into public.bookings (id, customer_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, payment_secured_at) values
  ('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'd0000000-0000-0000-0000-00000000000d', 'standard', now() + interval '2 days', 'requested', 14500, 1015, 1885, null),
  ('d0000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'd0000000-0000-0000-0000-00000000000d', 'standard', now() + interval '3 days', 'requested', 14500, 1015, 1885, null),
  ('d0000000-0000-0000-0000-000000000003', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'd0000000-0000-0000-0000-00000000000d', 'standard', now() + interval '4 days', 'requested', 14500, 1015, 1885, now()),
  ('d0000000-0000-0000-0000-000000000004', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'd0000000-0000-0000-0000-00000000000d', 'standard', now() + interval '5 days', 'cancelled', 14500, 1015, 1885, null);
-- F14: the pre-flight counts only unpaid OPEN work: in_progress, or accepted with scheduled_at > now() - 1 day.
-- History from the payments-off period (completed, disputed, an accepted job dated days ago) and secured jobs never block.
insert into public.bookings (id, customer_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, payment_secured_at) values
  ('d1000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'd0000000-0000-0000-0000-00000000000d', 'standard', now() - interval '5 days', 'completed',   14500, 1015, 1885, null),
  ('d1000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'd0000000-0000-0000-0000-00000000000d', 'standard', now() - interval '6 days', 'disputed',    14500, 1015, 1885, null),
  ('d1000000-0000-0000-0000-000000000003', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'd0000000-0000-0000-0000-00000000000d', 'standard', now() - interval '3 days', 'accepted',    14500, 1015, 1885, null),
  ('d1000000-0000-0000-0000-000000000004', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'd0000000-0000-0000-0000-00000000000d', 'standard', now() + interval '9 days', 'accepted',    14500, 1015, 1885, now());
select is((select count(*) from public.bookings where payment_secured_at is null
            and (status = 'in_progress' or (status = 'accepted' and scheduled_at > now() - interval '1 day'))),
  0::bigint, 'go-live preflight: history (completed, disputed, accepted 3 days ago) and a secured accepted job do not count');
insert into public.bookings (id, customer_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, payment_secured_at) values
  ('d1000000-0000-0000-0000-000000000005', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 'd0000000-0000-0000-0000-00000000000d', 'standard', now() + interval '10 days', 'accepted',   14500, 1015, 1885, null);
select is((select count(*) from public.bookings where payment_secured_at is null
            and (status = 'in_progress' or (status = 'accepted' and scheduled_at > now() - interval '1 day'))),
  1::bigint, 'go-live preflight: an unpaid accepted job dated ahead counts');
update public.bookings set scheduled_at = now() - interval '2 hours' where id = 'd1000000-0000-0000-0000-000000000005';
select is((select count(*) from public.bookings where payment_secured_at is null
            and (status = 'in_progress' or (status = 'accepted' and scheduled_at > now() - interval '1 day'))),
  1::bigint, 'go-live preflight: an unpaid accepted job dated two hours ago (inside the start window) counts');
update public.bookings set status = 'in_progress' where id = 'd1000000-0000-0000-0000-000000000005';
select is((select count(*) from public.bookings where payment_secured_at is null
            and (status = 'in_progress' or (status = 'accepted' and scheduled_at > now() - interval '1 day'))),
  1::bigint, 'go-live preflight: an unpaid in_progress job counts');
-- The script re-checks the pre-flight after the lock, so open work that appears between step 1 and step 2 stops it.
select throws_ok($q$do $g$ begin
  if exists (select 1 from public.bookings
              where payment_secured_at is null
                and (status = 'in_progress' or (status = 'accepted' and scheduled_at > now() - interval '1 day'))) then
    raise exception 'go_live_blocked_unpaid_open_work';
  end if;
end $g$$q$, 'P0001', 'go_live_blocked_unpaid_open_work', 'go-live: the in-transaction re-check blocks the script while open unpaid work exists');
select is((select enabled from private.feature_flags where name = 'payments_enabled'), false, 'go-live: a blocked script leaves the flag off');
delete from public.bookings where id = 'd1000000-0000-0000-0000-000000000005';
-- ---- script start
lock table public.bookings in share row exclusive mode;
do $$ begin
  if exists (select 1 from public.bookings
              where payment_secured_at is null
                and (status = 'in_progress' or (status = 'accepted' and scheduled_at > now() - interval '1 day'))) then
    raise exception 'go_live_blocked_unpaid_open_work';
  end if;
end $$;
with closed as (
  update public.bookings set status = 'expired'
   where status = 'requested' and payment_secured_at is null
  returning id)
insert into private.booking_events (booking_id, actor, action, from_status, to_status)
select id, null, 'go_live_expire', 'requested', 'expired' from closed;
update private.feature_flags set enabled = true where name = 'payments_enabled';
-- ---- script end
select is((select count(*) from public.bookings where id in ('d0000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000002') and status = 'expired'),
  2::bigint, 'go-live: the two unpaid requests were expired');
select is((select status from public.bookings where id = 'd0000000-0000-0000-0000-000000000003'), 'requested', 'go-live: the secured request is untouched');
select is((select status from public.bookings where id = 'd0000000-0000-0000-0000-000000000004'), 'cancelled', 'go-live: a cancelled booking is untouched');
select is((select count(*) from private.booking_events where action = 'go_live_expire'), 2::bigint, 'go-live: two go_live_expire audit rows');
select is((select enabled from private.feature_flags where name = 'payments_enabled'), true, 'go-live: the flag is on');
select is((select count(*) from private.feature_flag_changes), 1::bigint, 'go-live: the flip is audited');
set local role authenticated;
set local request.jwt.claims = '{"sub":"dddddddd-dddd-dddd-dddd-dddddddddddd","role":"authenticated"}';
select is(public.payments_enabled(), true, 'go-live: a signed-in user now reads payments_enabled() = true');
reset role;
-- Emergency roll back (spec section 7): one statement, audited.
update private.feature_flags set enabled = false where name = 'payments_enabled';
select is((select count(*) from private.feature_flag_changes), 2::bigint, 'rollback: the flip back is audited too');

-- ------------------------------------------------------------------ the constants, in one place
select results_eq($$select open_cap_payments_off, open_cap_payments_on, hold_minutes from private.booking_rules()$$, $$values (10, 3, 30)$$,
  'booking_rules(): cap 10 while off, 3 while on, 30-minute hold');
select ok(not has_function_privilege('anon', 'private.booking_rules()', 'execute') and not has_function_privilege('authenticated', 'private.booking_rules()', 'execute'),
  'no client role can execute booking_rules()');

-- ------------------------------------------------------------------ the flag: shape and access
select is((select count(*) from private.feature_flags), 1::bigint, 'exactly one flag row');
select ok((select relrowsecurity from pg_class where oid = 'private.feature_flags'::regclass), 'RLS is on for feature_flags');
select ok((select relrowsecurity from pg_class where oid = 'private.feature_flag_changes'::regclass), 'RLS is on for feature_flag_changes');
select ok(not (has_table_privilege('anon', 'private.feature_flags', 'select') or has_table_privilege('anon', 'private.feature_flags', 'update')
            or has_table_privilege('authenticated', 'private.feature_flags', 'select') or has_table_privilege('authenticated', 'private.feature_flags', 'update')
            or has_table_privilege('authenticated', 'private.feature_flags', 'insert') or has_table_privilege('authenticated', 'private.feature_flags', 'delete')),
  'anon and authenticated hold no privilege on feature_flags');
select ok(not (has_table_privilege('anon', 'private.feature_flag_changes', 'select') or has_table_privilege('authenticated', 'private.feature_flag_changes', 'select')),
  'anon and authenticated hold no privilege on feature_flag_changes');
select throws_ok($$insert into private.feature_flags (name, enabled) values ('something_else', true)$$, '23514', null,
  'an unknown flag name is refused by the check constraint');
select throws_ok($$update private.feature_flags set name = 'x' where name = 'payments_enabled'$$, '42501', 'feature_flag_protected', 'the flag cannot be renamed');
select throws_ok($$delete from private.feature_flags$$, '42501', 'feature_flag_protected', 'the flag row cannot be deleted');

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select throws_ok($$update private.feature_flags set enabled = true$$, '42501', null, 'a signed-in user cannot change the flag');
select throws_ok($$select * from private.feature_flags$$, '42501', null, 'a signed-in user cannot read the flag table');
select is(public.payments_enabled(), false, 'a signed-in user reads the flag through payments_enabled(): off');
reset role;
set local role anon;
select throws_ok($$select public.payments_enabled()$$, '42501', null, 'anon cannot execute payments_enabled()');
select throws_ok($$update private.feature_flags set enabled = true$$, '42501', null, 'anon cannot change the flag');
reset role;
select ok((select p.prosecdef from pg_proc p where p.oid = 'public.payments_enabled()'::regprocedure), 'payments_enabled is security definer');
select ok((select coalesce(p.proconfig, '{}') @> array['search_path=""'] from pg_proc p where p.oid = 'public.payments_enabled()'::regprocedure),
  'payments_enabled pins search_path');

-- ------------------------------------------------------------------ payments OFF: create_booking
-- A: an unpaid request 31 minutes old (future date), an unpaid request whose date has passed, a SECURED request whose
-- date has passed (never touched), a request already assigned to the pro (a4), and an accepted job whose date has
-- passed (a5: must not count towards the cap). B: one old unpaid request.
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, created_at, payment_secured_at) values
  ('c0000000-0000-0000-0000-0000000000a1', '11111111-1111-1111-1111-111111111111', null, 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '20 days', 'requested', 14500, 1015, 1885, now() - interval '31 minutes', null),
  ('c0000000-0000-0000-0000-0000000000a2', '11111111-1111-1111-1111-111111111111', null, 'a0000000-0000-0000-0000-00000000000a', 'standard', now() - interval '2 days',  'requested', 14500, 1015, 1885, now() - interval '5 days', null),
  ('c0000000-0000-0000-0000-0000000000a3', '11111111-1111-1111-1111-111111111111', null, 'a0000000-0000-0000-0000-00000000000a', 'standard', now() - interval '1 day',   'requested', 14500, 1015, 1885, now() - interval '4 days', now() - interval '4 days'),
  ('c0000000-0000-0000-0000-0000000000a4', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '40 days', 'requested', 14500, 1015, 1885, now() - interval '1 hour', null),
  ('c0000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', 'a0000000-0000-0000-0000-00000000000a', 'standard', now() - interval '3 days',  'accepted',  14500, 1015, 1885, now() - interval '9 days', null),
  ('c0000000-0000-0000-0000-0000000000b1', '22222222-2222-2222-2222-222222222222', null, 'b0000000-0000-0000-0000-00000000000b', 'standard', now() - interval '3 days',  'requested',  9500,  665, 1235, now() - interval '6 days', null);
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '1 day')$$, 'off: A books');
reset role;
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000a1'), 'requested',
  'off: a 31-minute-old unpaid request is NOT expired (this was the bug)');
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000a2'), 'expired', 'off: an unpaid request whose date passed is expired');
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000a3'), 'requested', 'off: a secured request is never expired');
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000a5'), 'accepted', 'off: an accepted job is never expired by this rule');
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000b1'), 'requested', 'off: another user''s past-date request is not touched by A''s call');
select is((select count(*) from private.booking_events where action = 'expire_past_request'), 1::bigint, 'off: one expire_past_request audit row');
select is((select count(*) from private.booking_events where action = 'expire_stale_hold'), 0::bigint, 'off: no expire_stale_hold audit row');

-- Cap 10 counting requested plus accepted-not-started. A holds a1, a4 and the new one = 3 (a5 is past, a3 is past).
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '2 days')$$, 'off: open request 4 (past the payments-on cap of 3)');
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '3 days')$$, 'off: open request 5');
select lives_ok($$select count(*) from (select public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + (n || ' days')::interval) from generate_series(4, 8) n) s$$,
  'off: open requests 6 to 10');
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '11 days')$$,
  null, 'open_booking_limit', 'off: the 11th open request is refused with open_booking_limit');
reset role;
select is((select count(*) from public.bookings where customer_id = '11111111-1111-1111-1111-111111111111'
             and status in ('requested', 'accepted') and scheduled_at > now()), 10::bigint,
  'off: A holds exactly 10 open requests (a secured past-date row and an accepted past-date job do not count)');

-- ------------------------------------------------------------------ payments OFF: accept_job, and accepted jobs still count
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select is(public.accept_job('c0000000-0000-0000-0000-0000000000a4'), 'accepted', 'off: a pro can accept an unpaid request');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select throws_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '12 days')$$,
  null, 'open_booking_limit', 'off: an accepted job that has not started still counts towards the cap');
reset role;
update public.bookings set status = 'in_progress' where id = 'c0000000-0000-0000-0000-0000000000a4';
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('a0000000-0000-0000-0000-00000000000a', 'standard', now() + interval '12 days')$$,
  'off: a job that has started no longer counts towards the cap');
reset role;

-- ------------------------------------------------------------------ the change is audited
update private.feature_flags set enabled = true where name = 'payments_enabled';
select is((select count(*) from private.feature_flag_changes), 3::bigint, 'turning the flag on writes one audit row');
update private.feature_flags set enabled = true where name = 'payments_enabled';
select is((select count(*) from private.feature_flag_changes), 3::bigint, 'a no-op update writes no audit row');

-- ------------------------------------------------------------------ payments ON: accept_job (L-c)
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, price_cents, booking_fee_cents, commission_cents, payment_secured_at) values
  ('c0000000-0000-0000-0000-0000000000c1', '22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333', 'b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '30 days', 9500, 665, 1235, null),
  ('c0000000-0000-0000-0000-0000000000c2', '22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333', 'b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '31 days', 9500, 665, 1235, now());
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select throws_ok($$select public.accept_job('c0000000-0000-0000-0000-0000000000c1')$$, null, 'payment_required', 'on: accepting an unpaid request fails with payment_required');
select is(public.accept_job('c0000000-0000-0000-0000-0000000000c2'), 'accepted', 'on: a secured request can be accepted');
reset role;
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000c1'), 'requested', 'on: the refused request is unchanged');

-- ------------------------------------------------------------------ payments ON: the 30-minute release is back, accepted jobs do not count
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '8 days')$$, 'on: B books');
reset role;
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000c1'), 'requested',
  'on: B''s fresh unpaid request (under 30 minutes) is not released');
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000b1'), 'expired',
  'on: B''s 6-day-old unpaid request is released by the 30-minute rule');
select is((select count(*) from private.booking_events where action = 'expire_stale_hold'), 1::bigint, 'on: one expire_stale_hold audit row');
update public.bookings set created_at = now() - interval '31 minutes' where id = 'c0000000-0000-0000-0000-0000000000c1';
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '9 days')$$, 'on: B books again');
reset role;
select is((select status from public.bookings where id = 'c0000000-0000-0000-0000-0000000000c1'), 'expired', 'on: the 31-minute-old unpaid request is released');
-- B holds an accepted+secured job (c2) and two requested: with payments on only the unpaid requested count (cap 3).
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select lives_ok($$select * from public.create_booking('b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '10 days')$$,
  'on: a third unpaid request is allowed (the accepted, secured job does not count)');
select throws_ok($$select * from public.create_booking('b0000000-0000-0000-0000-00000000000b', 'standard', now() + interval '13 days')$$,
  null, 'open_booking_limit', 'on: a fourth unpaid request is refused (cap 3)');
reset role;

-- ------------------------------------------------------------------ a missing row means ON
alter table private.feature_flags disable trigger feature_flags_guard;
delete from private.feature_flags;
alter table private.feature_flags enable trigger feature_flags_guard;
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select is(public.payments_enabled(), true, 'a missing flag row reads as on (the stricter rule)');
reset role;

select * from finish();
rollback;
