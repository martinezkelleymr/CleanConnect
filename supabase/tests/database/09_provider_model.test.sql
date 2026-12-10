-- ADR 0003 (provider model): tables, grants, triggers, eligibility, matching, assignment and the pro RPCs.
-- Roles: anon, customer (owner of the property), stranger, assigned pro, other pros, a plain user, the lead (owner role,
-- no JWT claims). Times: a Monday is computed from now() so the file never goes stale; DST cases use fixed dates.
begin;
select plan(347);

-- ---------------------------------------------------------------- fixtures (database owner, no service_role: D6)
-- Fixed times as session settings, so a client-role statement can read them: next Monday 10:00 / 15:00 and Tuesday 10:00
-- (America/New_York wall clock), always between 2 and 8 days ahead.
select set_config('t.mon', (date_trunc('week', (now() at time zone 'America/New_York') + interval '8 days'))::text, true);
select set_config('t.m10', ((current_setting('t.mon')::timestamp + interval '10 hours') at time zone 'America/New_York')::text, true);
select set_config('t.m15', ((current_setting('t.mon')::timestamp + interval '15 hours') at time zone 'America/New_York')::text, true);
select set_config('t.m0710', ((current_setting('t.mon')::timestamp + interval '7 hours 10 minutes') at time zone 'America/New_York')::text, true);
select set_config('t.t10', ((current_setting('t.mon')::timestamp + interval '1 day 10 hours') at time zone 'America/New_York')::text, true);
select set_config('t.w10', ((current_setting('t.mon')::timestamp + interval '2 days 10 hours') at time zone 'America/New_York')::text, true);
select set_config('t.h10', ((current_setting('t.mon')::timestamp + interval '3 days 10 hours') at time zone 'America/New_York')::text, true);

insert into auth.users (id, email) values
  ('c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'c@example.test'), ('b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5', 's@example.test'), ('b4b4b4b4-b4b4-b4b4-b4b4-b4b4b4b4b4b4', 's2@example.test'),
  ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'p1@example.test'), ('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'p1b@example.test'), ('a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'p2@example.test'), ('a4a4a4a4-a4a4-a4a4-a4a4-a4a4a4a4a4a4', 'p3@example.test'),
  ('a5a5a5a5-a5a5-a5a5-a5a5-a5a5a5a5a5a5', 'p4@example.test'), ('a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6', 'p5@example.test'), ('a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', 'p6@example.test'), ('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8', 'p7@example.test'),
  ('b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1', 'u@example.test'), ('b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2', 'u2@example.test'), ('b3b3b3b3-b3b3-b3b3-b3b3-b3b3b3b3b3b3', 'sa@example.test');
update public.profiles set display_name = 'Cora' where id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1';
update public.profiles set role = 'pro' where id in ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'a4a4a4a4-a4a4-a4a4-a4a4-a4a4a4a4a4a4', 'a5a5a5a5-a5a5-a5a5-a5a5-a5a5a5a5a5a5', 'a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6', 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', 'a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8');
update public.profiles set role = 'super_admin' where id = 'b3b3b3b3-b3b3-b3b3-b3b3-b3b3b3b3b3b3';
insert into public.pros (id, public_name, bio, service_zips, languages, years_experience, rating, reviews_count, jobs_completed,
                         active, background_check_status, accepting_jobs, stripe_account_id, hourly_floor_cents) values
  ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1',  'Ana R.',  'P1 bio',  '{33101}', '{en,es}', 5, 4.90, 5, 40, true,  'passed',  true,  'acct_p1', 2500),
  ('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'Beto S.', 'P1b bio', '{33101}', '{en}',    2, 4.50, 1, 3,  true,  'passed',  true,  'acct_p1b', 2000),
  ('a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3',  'Cleo T.', 'P2 bio',  '{33101}', '{en}',    1, 0,    0, 0,  false, 'pending', true,  null, null),
  ('a4a4a4a4-a4a4-a4a4-a4a4-a4a4a4a4a4a4',  'Dina W.', 'P3 bio',  '{33301}', '{en}',    1, 4.00, 2, 2,  true,  'passed',  true,  null, null),
  ('a5a5a5a5-a5a5-a5a5-a5a5-a5a5a5a5a5a5',  'Eli V.',  'P4 bio',  '{33101}', '{en}',    1, 4.00, 2, 2,  true,  'passed',  true,  null, null),
  ('a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6',  'Fay Q.',  'P5 bio',  '{33101}', '{en}',    1, 4.00, 2, 2,  true,  'passed',  false, null, null),
  ('a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7',  'Gus N.',  'P6 bio',  '{33101}', '{en}',    1, 4.00, 2, 2,  true,  'passed',  true,  null, null),
  ('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8',  'Hana K.', 'P7 bio',  '{33101}', '{en}',    1, 4.00, 2, 2,  true,  'passed',  true,  null, null);
insert into public.pro_services (pro_id, service) values
  ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'standard'), ('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'standard'), ('a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'standard'), ('a4a4a4a4-a4a4-a4a4-a4a4-a4a4a4a4a4a4', 'standard'),
  ('a5a5a5a5-a5a5-a5a5-a5a5-a5a5a5a5a5a5', 'deep'), ('a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6', 'standard'), ('a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', 'standard'), ('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8', 'standard');
insert into public.pro_availability (pro_id, weekday, start_min, end_min)
  select p, 1, 480, 1080 from unnest(array['a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'a4a4a4a4-a4a4-a4a4-a4a4-a4a4a4a4a4a4', 'a5a5a5a5-a5a5-a5a5-a5a5-a5a5a5a5a5a5', 'a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6', 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7']::uuid[]) p;
insert into public.pro_availability (pro_id, weekday, start_min, end_min) values ('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8', 1, 540, 1020);
insert into public.properties (id, owner_id, kind, address_line, zip, beds, baths, access_notes) values
  ('e1000000-0000-0000-0000-0000000000e1',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1',  'home', '1 Ocean Dr', '33101', 3, 2, 'lockbox 1234'),
  ('e2000000-0000-0000-0000-0000000000e2', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1',  'home', '2 Ocean Dr', '33101', 2, 1, 'gate 5555'),
  ('e3000000-0000-0000-0000-0000000000e3', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1',  'home', '3 Far Rd',   '99999', 2, 1, null),
  ('e4000000-0000-0000-0000-0000000000e4',  'b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5',  'home', '4 Stranger St', '33101', 2, 1, 'secret'),
  ('e5000000-0000-0000-0000-0000000000e5', 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', 'home', '5 Pro Pl',   '33101', 2, 1, null);
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, pro_assigned_at) values
  ('f0000000-0000-0000-0000-000000000001',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', null, 'e1000000-0000-0000-0000-0000000000e1',  'standard', current_setting('t.m10')::timestamptz, 'requested', 14500, 1015, 1885, null),
  ('f0000000-0000-0000-0000-000000000002',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', null, 'e1000000-0000-0000-0000-0000000000e1',  'standard', current_setting('t.m15')::timestamptz, 'requested', 14500, 1015, 1885, null),
  ('f0000000-0000-0000-0000-000000000003',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', null, 'e1000000-0000-0000-0000-0000000000e1',  'standard', current_setting('t.t10')::timestamptz, 'requested', 14500, 1015, 1885, null),
  ('f0000000-0000-0000-0000-000000000004',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', null, 'e2000000-0000-0000-0000-0000000000e2', 'standard', current_setting('t.m10')::timestamptz, 'requested', 14500, 1015, 1885, null),
  ('f0000000-0000-0000-0000-000000000005', 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', null, 'e5000000-0000-0000-0000-0000000000e5', 'standard', current_setting('t.m15')::timestamp::timestamptz, 'requested', 14500, 1015, 1885, null),
  ('f0000000-0000-0000-0000-000000000006',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', null, 'e1000000-0000-0000-0000-0000000000e1',  'standard', now() + interval '20 days', 'cancelled', 14500, 1015, 1885, null),
  ('f0000000-0000-0000-0000-000000000007', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', null, 'e1000000-0000-0000-0000-0000000000e1',  'standard', now() + interval '21 days', 'expired',   14500, 1015, 1885, null),
  ('f0000000-0000-0000-0000-000000000008',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', null, 'e1000000-0000-0000-0000-0000000000e1',  'standard', current_setting('t.w10')::timestamptz, 'requested', 14500, 1015, 1885, null),
  ('f0000000-0000-0000-0000-000000000009', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.h10')::timestamptz, 'accepted', 14500, 1015, 1885, now());

-- ================================================================ tables and grants
-- 1. anon and the public columns of pros (U1)
set local role anon;
select lives_ok($$select id, public_name, bio, service_zips, rating, reviews_count, jobs_completed, languages, years_experience, active from public.pros$$,
  'anon selects every public pros column');
select throws_ok($$select hourly_floor_cents from public.pros$$, '42501', null, 'anon cannot read hourly_floor_cents any more');
select throws_ok($$select accepting_jobs from public.pros$$, '42501', null, 'anon cannot read accepting_jobs');
select throws_ok($$select background_check_status from public.pros$$, '42501', null, 'anon cannot read background_check_status');
select throws_ok($$select payout_status from public.pros$$, '42501', null, 'anon cannot read payout_status');
select throws_ok($$select stripe_account_id from public.pros$$, '42501', null, 'anon cannot read stripe_account_id');
select throws_ok($$select created_at from public.pros$$, '42501', null, 'anon cannot read created_at');
select throws_ok($$select * from public.pros$$, '42501', null, 'select * fails for anon');
select is((select count(*) from public.pros), 7::bigint, 'anon sees active pros only (P2 is inactive)');
reset role;
-- 2. a stranger gets the same
set local role authenticated;
set local request.jwt.claims = '{"sub":"b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5","role":"authenticated"}';
select throws_ok($$select hourly_floor_cents from public.pros$$, '42501', null, 'a signed-in non-party cannot read hourly_floor_cents');
select throws_ok($$select accepting_jobs from public.pros$$, '42501', null, 'a signed-in non-party cannot read accepting_jobs');
select is((select count(*) from public.pros where id = 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'), 0::bigint, 'a stranger cannot see an inactive pro');
reset role;
-- 3. a customer reads the pro on their own booking even when that pro became inactive
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents) values
  ('f1000000-0000-0000-0000-000000000001', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '60 days', 'requested', 14500, 1015, 1885);
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is((select count(*) from public.pros where id = 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'), 1::bigint, 'a customer reads the (inactive) pro on their own booking');
select is((select public_name from public.pros where id = 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'), 'Cleo T.', 'and sees the public name');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b4b4b4b4-b4b4-b4b4-b4b4-b4b4b4b4b4b4","role":"authenticated"}';
select is((select count(*) from public.pros where id = 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'), 0::bigint, 'another stranger does not');
reset role;
delete from public.bookings where id = 'f1000000-0000-0000-0000-000000000001';
-- 4. a pro edits own public fields only (U2)
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select lives_ok($$update public.pros set public_name = 'Ana Ru.', accepting_jobs = true, languages = '{en,es,pt}', years_experience = 6, bio = 'new'$$,
  'a pro updates public_name, accepting_jobs, languages, years_experience and bio');
select throws_ok($$update public.pros set public_name = repeat('x', 41)$$, '23514', null, 'a 41-character public_name is refused');
select throws_ok($$update public.pros set languages = '{xx}'$$, '23514', null, 'an unknown language is refused');
select throws_ok($$update public.pros set rating = 5$$, '42501', null, 'a pro cannot write rating');
select throws_ok($$update public.pros set reviews_count = 99$$, '42501', null, 'a pro cannot write reviews_count');
select throws_ok($$update public.pros set jobs_completed = 99$$, '42501', null, 'a pro cannot write jobs_completed');
select throws_ok($$update public.pros set active = false$$, '42501', null, 'a pro cannot write active');
select throws_ok($$update public.pros set background_check_status = 'passed'$$, '42501', null, 'a pro cannot write background_check_status');
select throws_ok($$update public.pros set hourly_floor_cents = 1$$, '42501', null, 'a pro cannot write hourly_floor_cents');
select throws_ok($$select accepting_jobs from public.pros$$, '42501', null, 'a pro cannot select accepting_jobs even on their own row (my_pro_status serves it)');
select lives_ok($$update public.pros set public_name = 'hijack' where id = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'$$, 'updating another pro''s row is not an error (0 rows)');
reset role;
select is((select public_name from public.pros where id = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'), 'Beto S.', 'the other pro''s name did not change');
update public.pros set public_name = 'Ana R.', languages = '{en,es}', years_experience = 5, bio = 'P1 bio' where id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1';
-- 5. R3
select throws_ok($$update public.pros set active = true where id = 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'$$, '23514', null, 'R3: a pro with a pending background check cannot be activated');
-- 6. the zip trigger
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select throws_ok($$update public.pros set service_zips = '{99999}'$$, '22023', 'invalid_input', 'a zip that is not in service_areas is refused');
select lives_ok($$update public.pros set service_zips = '{33101,33139}'$$, 'seeded zips are accepted');
reset role;
update public.pros set service_zips = '{33101}' where id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1';
-- 7. service_areas
set local role anon;
select is((select count(*) from public.service_areas where zip = '33101'), 1::bigint, 'anon reads service_areas');
select throws_ok($$insert into public.service_areas (zip, county, city) values ('33102', 'broward', 'X')$$, '42501', null, 'anon cannot insert service_areas');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select throws_ok($$insert into public.service_areas (zip, county, city) values ('33102', 'broward', 'X')$$, '42501', null, 'a signed-in user cannot insert service_areas');
select throws_ok($$delete from public.service_areas$$, '42501', null, 'a signed-in user cannot delete service_areas');
reset role;

-- 8. pro_services
set local role anon;
select is((select count(*) from public.pro_services), 7::bigint, 'anon sees only active pros'' services (P2''s row is hidden)');
select throws_ok($$insert into public.pro_services (service) values ('standard')$$, '42501', null, 'anon cannot insert pro_services');
reset role;
update public.service_prices set active = false where code = 'move_out';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select lives_ok($$insert into public.pro_services (service) values ('deep')$$, 'a pro adds a service to their own list');
select throws_ok($$insert into public.pro_services (pro_id, service) values ('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'move_out')$$, '42501', null, 'a pro cannot name another pro_id (no column grant)');
select throws_ok($$insert into public.pro_services (service) values ('inside_fridge')$$, '42501', null, 'an add-on code is refused');
select throws_ok($$insert into public.pro_services (service) values ('move_out')$$, '42501', null, 'an inactive service is refused');
select throws_ok($$update public.pro_services set service = 'deep'$$, '42501', null, 'there is no update grant');
select is((select count(*) from public.pro_services where pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 2::bigint, 'a pro reads their own rows (plus the public rows of active pros)');
select lives_ok($$delete from public.pro_services where pro_id = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'$$, 'deleting another pro''s row is not an error (0 rows)');
select lives_ok($$delete from public.pro_services where service = 'deep'$$, 'a pro removes their own row');
reset role;
select is((select count(*) from public.pro_services where pro_id = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'), 1::bigint, 'the other pro''s service row is still there');
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select throws_ok($$insert into public.pro_services (service) values ('standard')$$, '42501', null, 'a plain user cannot add a service');
reset role;
-- 9. pro_availability
set local role anon;
select throws_ok($$select * from public.pro_availability$$, '42501', null, 'anon cannot read availability');
select throws_ok($$insert into public.pro_availability (weekday, start_min, end_min) values (2, 480, 600)$$, '42501', null, 'anon cannot write availability');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select lives_ok($$insert into public.pro_availability (weekday, start_min, end_min) values (2, 480, 600)$$, 'a pro adds an own window');
select lives_ok($$update public.pro_availability set end_min = 660 where weekday = 2$$, 'a pro edits an own window');
select throws_ok($$insert into public.pro_availability (weekday, start_min, end_min) values (3, 600, 500)$$, '23514', null, 'end before start is refused');
select throws_ok($$insert into public.pro_availability (pro_id, weekday, start_min, end_min) values ('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 3, 480, 600)$$, '42501', null, 'a pro cannot write another pro_id');
select lives_ok($$do $t$ declare d text; begin
    begin insert into public.pro_availability (weekday, start_min, end_min) values (2, 600, 700);
      raise exception 'no error';
    exception when sqlstate '22023' then
      get stacked diagnostics d = pg_exception_detail;
      if d is distinct from 'availability_overlap' then raise exception 'wrong detail %', d; end if;
    end; end $t$
$$, 'an overlapping window on the same weekday gives invalid_input / availability_overlap');
select lives_ok($$insert into public.pro_availability (weekday, start_min, end_min) values (2, 660, 700)$$, 'a window that only touches the end is fine');
select lives_ok($$delete from public.pro_availability where weekday = 2$$, 'a pro removes their own windows');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select is((select count(*) from public.pro_availability where pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 0::bigint, 'another pro reads none of P1''s windows');
select lives_ok($$update public.pro_availability set start_min = 0 where pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'$$, 'editing another pro''s window is not an error (0 rows)');
reset role;
select is((select start_min from public.pro_availability where pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1' and weekday = 1), 480::smallint, 'P1''s Monday window is unchanged');
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is((select count(*) from public.pro_availability), 0::bigint, 'a customer reads no availability');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select throws_ok($$insert into public.pro_availability (weekday, start_min, end_min) values (2, 480, 600)$$, '42501', null, 'a plain user cannot add availability');
reset role;
-- 21 windows for P6 (the fixture Monday window plus 20), then the 22nd is refused
insert into public.pro_availability (pro_id, weekday, start_min, end_min)
  select 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', d, k * 400, k * 400 + 300 from generate_series(2, 7) d, generate_series(0, 2) k;
insert into public.pro_availability (pro_id, weekday, start_min, end_min) values ('a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', 1, 0, 300), ('a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', 1, 1100, 1200);
select is((select count(*) from public.pro_availability where pro_id = 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7'), 21::bigint, 'P6 holds 21 windows');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7","role":"authenticated"}';
select lives_ok($$do $t$ declare d text; begin
    begin insert into public.pro_availability (weekday, start_min, end_min) values (2, 1350, 1400);
      raise exception 'no error';
    exception when sqlstate '22023' then
      get stacked diagnostics d = pg_exception_detail;
      if d is distinct from 'availability_limit' then raise exception 'wrong detail %', d; end if;
    end; end $t$
$$, 'a 22nd window gives invalid_input / availability_limit');
reset role;

-- 10. pro_applications
set local role anon;
select throws_ok($$select * from public.pro_applications$$, '42501', null, 'anon cannot read applications');
select throws_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack) values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, '42501', null, 'anon cannot apply');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select lives_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack) values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, 'a plain user applies');
select is((select status from public.pro_applications), 'submitted', 'the new application is submitted');
select is((select applicant_id from public.pro_applications), 'b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1'::uuid, 'applicant_id defaulted to the caller');
select throws_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack) values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, '23505', null, 'a second open application is refused');
select throws_ok($$insert into public.pro_applications (applicant_id, legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack)
  values ('b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2', 'Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, '42501', null, 'a client cannot set applicant_id');
select throws_ok($$insert into public.pro_applications (status, legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack)
  values ('approved', 'Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, '42501', null, 'a client cannot set status');
select throws_ok($$update public.pro_applications set status = 'approved'$$, '42501', null, 'a client cannot update status');
select throws_ok($$update public.pro_applications set legal_name = 'X Y'$$, '42501', null, 'there is no update grant at all');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5","role":"authenticated"}';
select is((select count(*) from public.pro_applications), 0::bigint, 'a stranger reads no application');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select lives_ok($$delete from public.pro_applications where status = 'submitted'$$, 'a user withdraws their submitted application');
reset role;
select is((select count(*) from public.pro_applications), 0::bigint, 'the withdrawn row is gone');
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select lives_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack) values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, 'the user applies again');
reset role;
update public.pro_applications set status = 'approved', reviewed_at = now() where applicant_id = 'b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1';
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select lives_ok($$delete from public.pro_applications$$, 'deleting an approved application is not an error');
reset role;
select is((select count(*) from public.pro_applications where applicant_id = 'b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1'), 1::bigint, 'but it affects 0 rows: an approved application cannot be withdrawn');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select throws_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack) values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, '42501', null, 'a pro cannot apply (role must be user)');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b3b3b3b3-b3b3-b3b3-b3b3-b3b3b3b3b3b3","role":"authenticated"}';
select throws_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack) values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, '42501', null, 'a super_admin cannot apply');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2","role":"authenticated"}';
select throws_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack)
  values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, false, true)$$, '23514', null, 'consents_to_check = false is refused');
select throws_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack)
  values ('Una Persona', '3055550100', '{33101}', '{standard}', true, true, true)$$, '23514', null, 'a phone that is not E.164 US is refused');
select throws_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack, languages)
  values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true, '{xx}')$$, '23514', null, 'an unknown language is refused');
reset role;
-- re-apply wait (30 days, from private.provider_rules())
insert into public.pro_applications (applicant_id, legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack, status, reviewed_at, created_at)
  values ('b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2', 'Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true, 'rejected', now() - interval '10 days', now() - interval '12 days');
set local role authenticated;
set local request.jwt.claims = '{"sub":"b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2","role":"authenticated"}';
select throws_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack) values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, 'P0001', 'reapply_too_soon', 'a rejected applicant cannot re-apply within 30 days');
reset role;
update public.pro_applications set reviewed_at = now() - interval '31 days' where applicant_id = 'b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2';
set local role authenticated;
set local request.jwt.claims = '{"sub":"b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2","role":"authenticated"}';
select lives_ok($$insert into public.pro_applications (legal_name, phone, service_zips, services, has_own_supplies, consents_to_check, contractor_ack) values ('Una Persona', '+13055550100', '{33101}', '{standard}', true, true, true)$$, 'after 31 days the applicant can re-apply');
select is((select count(*) from public.pro_applications), 2::bigint, 'the old rejected row and the new one are both visible to the applicant');
select is((select count(*) from public.pro_applications where status = 'rejected' and reviewed_at is not null), 1::bigint, 'the applicant reads reviewed_at of their own application (reapply date)');
reset role;

-- 11. B10: the signup trigger reads display_name, then full_name, then name; never a role
insert into auth.users (id, email, raw_user_meta_data) values
  ('d1000000-0000-0000-0000-000000000001', 'n1@example.test', '{"display_name":"Dee"}'),
  ('d1000000-0000-0000-0000-000000000002', 'n2@example.test', '{"full_name":"Fiona"}'),
  ('d1000000-0000-0000-0000-000000000003', 'n3@example.test', '{"name":"Nora"}'),
  ('d1000000-0000-0000-0000-000000000004', 'n4@example.test', '{"display_name":"Dee","full_name":"Fiona","name":"Nora"}'),
  ('d1000000-0000-0000-0000-000000000005', 'n5@example.test', '{}'),
  ('d1000000-0000-0000-0000-000000000006', 'n6@example.test', '{"role":"super_admin","display_name":"Mallory"}');
select is((select display_name from public.profiles where id = 'd1000000-0000-0000-0000-000000000001'), 'Dee', 'B10: display_name is stored');
select is((select display_name from public.profiles where id = 'd1000000-0000-0000-0000-000000000002'), 'Fiona', 'B10: full_name alone is stored');
select is((select display_name from public.profiles where id = 'd1000000-0000-0000-0000-000000000003'), 'Nora', 'B10: name alone is stored');
select is((select display_name from public.profiles where id = 'd1000000-0000-0000-0000-000000000004'), 'Dee', 'B10: display_name wins over full_name and name');
select is((select display_name from public.profiles where id = 'd1000000-0000-0000-0000-000000000005'), null, 'B10: no name gives null');
select is((select role from public.profiles where id = 'd1000000-0000-0000-0000-000000000006'), 'user', 'B10: a role in the metadata is still ignored');

-- ================================================================ eligibility: pro_block_reason (as the lead / the owner role)
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, true), null, 'eligible: P1 is free');
select is(public.pro_block_reason('a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, true), 'inactive', 'P2 (inactive, check pending) is blocked: inactive');
select is(public.pro_block_reason('a4a4a4a4-a4a4-a4a4-a4a4-a4a4a4a4a4a4', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, true), 'zip', 'P3 (other zip): zip');
select is(public.pro_block_reason('a5a5a5a5-a5a5-a5a5-a5a5-a5a5a5a5a5a5', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, true), 'service', 'P4 (no standard): service');
select is(public.pro_block_reason('a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, true), 'paused', 'P5 (paused): paused');
select is(public.pro_block_reason('b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, true), 'not_pro', 'a plain user: not_pro');
select is(public.pro_block_reason('a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', 'e5000000-0000-0000-0000-0000000000e5', 'standard', current_setting('t.m10')::timestamptz, null, true), 'own_property', 'the property owner: own_property');
select is(public.pro_block_reason('a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m15')::timestamptz, 'f0000000-0000-0000-0000-000000000005', true), 'own_property', 'the booking''s own customer: own_property');
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.t10')::timestamptz, null, true), 'hours', 'Tuesday 10:00 (no window): hours');
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m0710')::timestamptz, null, true), 'hours', 'Monday 07:10 (before the window): hours');
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e3000000-0000-0000-0000-0000000000e3', 'standard', current_setting('t.m10')::timestamptz, null, true), 'zip', 'an unserved zip: zip');
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'deep', current_setting('t.m10')::timestamptz, null, true), 'service', 'a service the pro does not offer: service');
select is(public.pro_block_reason('a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, false), null, 'trust-only: a paused pro passes');
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.t10')::timestamptz, null, false), null, 'trust-only: outside hours passes');
select is(public.pro_block_reason('a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, false), 'inactive', 'trust-only still blocks an inactive pro');
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents) values
  ('f1000000-0000-0000-0000-000000000002', 'b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e4000000-0000-0000-0000-0000000000e4', 'standard', current_setting('t.m10')::timestamptz + interval '90 minutes', 'requested', 14500, 1015, 1885);
select is(public.pro_block_reason('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, true), 'overlap', 'a pending job 90 minutes later overlaps the 3-hour job');
select is(public.pro_block_reason('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, false), null, 'trust-only: overlap passes');
update public.bookings set status = 'cancelled' where id = 'f1000000-0000-0000-0000-000000000002';
select is(public.pro_block_reason('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, true), null, 'a cancelled job no longer blocks');
-- DST: window 09:00 to 17:00 (P7), the Monday after each change in 2027
select is(public.pro_block_reason('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8', 'e1000000-0000-0000-0000-0000000000e1', 'standard', (timestamp '2027-11-08 09:00') at time zone 'America/New_York', null, true), null, 'DST (November): 09:00 local is inside 09:00-17:00');
select is(public.pro_block_reason('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8', 'e1000000-0000-0000-0000-0000000000e1', 'standard', (timestamp '2027-11-08 08:00') at time zone 'America/New_York', null, true), 'hours', 'DST (November): 08:00 local is outside');
select is(public.pro_block_reason('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8', 'e1000000-0000-0000-0000-0000000000e1', 'standard', (timestamp '2027-03-15 09:00') at time zone 'America/New_York', null, true), null, 'DST (March): 09:00 local is inside');
select is(public.pro_block_reason('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8', 'e1000000-0000-0000-0000-0000000000e1', 'standard', (timestamp '2027-03-15 08:00') at time zone 'America/New_York', null, true), 'hours', 'DST (March): 08:00 local is outside');
-- no client role runs it
set local role anon;
select throws_ok($$select public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now(), null, true)$$, '42501', null, 'anon cannot execute pro_block_reason');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select throws_ok($$select public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now(), null, true)$$, '42501', null, 'authenticated cannot execute pro_block_reason');
reset role;

-- ================================================================ list_available_pros
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select results_eq($$select pro_id from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz) order by public_name$$,
  $$values ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'::uuid), ('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'::uuid), ('a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7'::uuid), ('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8'::uuid)$$, 'C gets exactly the four eligible pros (P1, P1b, P6, P7), never P2 (inactive), P3 (zip), P4 (service) or P5 (paused)');
select results_eq($$select public_name, rating, reviews_count, jobs_completed, languages, years_experience from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamp::timestamptz) order by public_name limit 1$$,
  $$values ('Ana R.'::text, 4.90::numeric, 5, 40, '{en,es}'::text[], 5::smallint)$$, 'the listed fields are the public ones');
select is((select array_agg(a order by o) from (select a, o from pg_proc p, unnest(p.proargnames, p.proargmodes) with ordinality as u(a, m, o)
            where p.oid = 'public.list_available_pros(uuid, text, timestamptz)'::regprocedure and m = 't') s),
  array['pro_id', 'public_name', 'rating', 'reviews_count', 'jobs_completed', 'languages', 'years_experience'],
  'exactly the seven public columns: no hours, windows, other bookings or reason word');
select is((select count(*) from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.t10')::timestamptz)), 0::bigint, 'no pro is free outside every window');
select is((select count(*) from public.list_available_pros('e3000000-0000-0000-0000-0000000000e3', 'standard', current_setting('t.m10')::timestamptz)), 0::bigint, 'no pro is returned for an unserved zip');
select throws_ok($$select * from public.list_available_pros('e4000000-0000-0000-0000-0000000000e4', 'standard', current_setting('t.m10')::timestamptz)$$, 'P0002', 'not_found', 'a stranger''s property: not_found');
select throws_ok($$select * from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz + interval '7 minutes')$$, '22023', 'invalid_input', 'a start that is not on a 15-minute step is refused');
select throws_ok($$select * from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', now() - interval '1 hour')$$, '22023', 'invalid_input', 'a past time is refused');
select throws_ok($$select * from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '2 years')$$, '22023', 'invalid_input', 'more than a year ahead is refused');
select throws_ok($$select * from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'move_out', current_setting('t.m10')::timestamptz)$$, '22023', 'invalid_input', 'an inactive service is refused');
select throws_ok($$select * from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'inside_fridge', current_setting('t.m10')::timestamptz)$$, '22023', 'invalid_input', 'an add-on code is refused');
select throws_ok($$select * from public.list_available_pros(null, 'standard', current_setting('t.m10')::timestamptz)$$, '22023', 'invalid_input', 'a null argument is refused');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select throws_ok($$select * from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz)$$, 'P0002', 'not_found', 'a user who does not own the property: not_found');
reset role;
set local role anon;
select throws_ok($$select * from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz)$$, '42501', null, 'anon cannot execute list_available_pros');
reset role;

-- /book/ saves the property first, then lists pros for it: a property created by the caller a moment ago works.
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select lives_ok($$insert into public.properties (id, kind, address_line, zip, beds, baths) values ('e9000000-0000-0000-0000-0000000000e9', 'home', '9 New St', '33101', 2, 1)$$, 'C saves a new property');
select results_eq($$select pro_id from public.list_available_pros('e9000000-0000-0000-0000-0000000000e9', 'standard', current_setting('t.m10')::timestamptz) order by public_name$$,
  $$values ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'::uuid), ('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'::uuid), ('a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7'::uuid), ('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8'::uuid)$$, 'list_available_pros works for a just-created property owned by the caller');
reset role;

-- ================================================================ assign_pro
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000001', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'assigned', 'C assigns P1');
reset role;
select is((select pro_id from public.bookings where id = 'f0000000-0000-0000-0000-000000000001'), 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'::uuid, 'the booking now carries the pro');
select ok((select pro_assigned_at is not null from public.bookings where id = 'f0000000-0000-0000-0000-000000000001'), 'pro_assigned_at was set by the trigger');
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-000000000001' and action = 'assign_pro'), 1::bigint, 'one assign_pro audit row');
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000001', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'assigned', 'the same call again is idempotent');
reset role;
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-000000000001' and action = 'assign_pro'), 1::bigint, 'and writes no second audit row');
-- every refusal is the same word with no detail
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'), 'pro_unavailable', 'refused: inactive pro');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a4a4a4a4-a4a4-a4a4-a4a4-a4a4a4a4a4a4'), 'pro_unavailable', 'refused: wrong zip');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a5a5a5a5-a5a5-a5a5-a5a5-a5a5a5a5a5a5'), 'pro_unavailable', 'refused: no such service');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6'), 'pro_unavailable', 'refused: paused');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1'), 'pro_unavailable', 'refused: a plain user');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000003', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'pro_unavailable', 'refused: outside the pro''s hours');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000004', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'pro_unavailable', 'refused: overlaps P1''s pending job');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'), 'pro_unavailable', 'the refusal is the bare word: no detail, no reason');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000005', 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7'), 'pro_unavailable', 'refused: a pro cannot take their own booking');
reset role;
-- no pro can assign themself; strangers and anon are refused
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'not_found', 'a pro cannot assign themself to a customer''s booking');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'not_found', 'a stranger cannot assign');
reset role;
set local role anon;
select throws_ok($$select public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1')$$, '42501', null, 'anon cannot execute assign_pro');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro(null, 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'invalid_input', 'a null booking id is refused');
-- replace a pending pro, then accepted is final
select is(public.assign_pro('f0000000-0000-0000-0000-000000000001', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'), 'assigned', 'C replaces the pending pro');
reset role;
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-000000000001' and action = 'reassign_pro'), 1::bigint, 'one reassign_pro audit row');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select is(public.accept_job('f0000000-0000-0000-0000-000000000001'), 'accepted', 'the new pro accepts');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000001', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'invalid_transition', 'after acceptance no assignment is possible');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000006', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'invalid_transition', 'a cancelled booking cannot be assigned');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000007', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'invalid_transition', 'an expired booking cannot be assigned');
reset role;

-- ================================================================ the trigger, as the lead (owner role, no JWT claims)
select set_config('request.jwt.claims', '', true);
select throws_ok($$update public.bookings set pro_id = 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3' where id = 'f0000000-0000-0000-0000-000000000008'$$, 'P0001', 'pro_unavailable', 'lead: an inactive pro cannot be assigned');
select lives_ok($$update public.bookings set pro_id = 'a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6' where id = 'f0000000-0000-0000-0000-000000000008'$$, 'lead: a paused pro can be assigned (trust rules only)');
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-000000000008' and action = 'lead_assign_pro' and actor is null
            and from_status = 'requested' and to_status = 'requested' and db_user = session_user), 1::bigint,
  'lead: a lead_assign_pro audit row with a null actor, from_status/to_status = old/new status (F9) and db_user = session_user');
select ok((select pro_assigned_at is not null from public.bookings where id = 'f0000000-0000-0000-0000-000000000008'), 'lead: pro_assigned_at was set');
select throws_ok($$update public.bookings set pro_id = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2' where id = 'f0000000-0000-0000-0000-000000000009'$$, '55000', null, 'lead: assigning on an accepted booking is invalid_transition');
select lives_ok($$update public.bookings set pro_id = null, status = 'requested' where id = 'f0000000-0000-0000-0000-000000000009'$$, 'lead: unassigning from accepted back to requested is allowed');
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-000000000009' and action = 'lead_unassign_pro' and actor is null
            and from_status = 'accepted' and to_status = 'requested'), 1::bigint, 'lead: a lead_unassign_pro audit row records accepted -> requested (F9, test 23)');
select is((select pro_assigned_at from public.bookings where id = 'f0000000-0000-0000-0000-000000000009'), null, 'lead: pro_assigned_at cleared');
select throws_ok($$update public.bookings set pro_id = null, status = 'cancelled' where id = 'f0000000-0000-0000-0000-000000000008'$$, '55000', null, 'lead: unassign must set the status back to requested');
select lives_ok($$update public.bookings set price_cents = price_cents where id = 'f0000000-0000-0000-0000-000000000008'$$, 'an update that does not touch pro_id is not intercepted');

-- ================================================================ pro actions
-- Jobs for P1 at fixed offsets from now(), inserted as the owner (an insert does not fire the pro trigger).
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, pro_assigned_at) values
  ('f0000000-0000-0000-0000-000000000010',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '3 hours',  'accepted',    14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000011',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e2000000-0000-0000-0000-0000000000e2','standard', now() + interval '1 hour',   'accepted',    14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000012',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() - interval '13 hours', 'accepted',    14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000013',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() - interval '25 hours', 'accepted',    14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000014',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '70 minutes','requested',  14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000015',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() - interval '1 hour',   'completed',   14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000016',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '2 days',   'cancelled',   14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000017',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() - interval '5 hours',  'accepted',    14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000019', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '90 minutes','accepted',   14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000020', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '4 days',   'requested',   14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000027', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '5 days',   'requested',   14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000021',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '6 days',   'requested',   14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000022',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() - interval '1 hour' + interval '1 minute', 'requested', 14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000023',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2','e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '7 days',   'requested',   14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000024',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2','e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '8 days',   'accepted',    14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000025',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2','e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '10 hours', 'accepted',    14500, 1015, 1885, now()),
  ('f0000000-0000-0000-0000-000000000026',  'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2','e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '9 days',   'in_progress', 14500, 1015, 1885, now());
-- accept_job (B8, date check)
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select is(public.accept_job('f0000000-0000-0000-0000-000000000027'), 'accepted', 'accept_job: the assigned, active pro accepts');
select throws_ok($$select public.accept_job('f0000000-0000-0000-0000-000000000022')$$, '55000', 'invalid_transition', 'accept_job: a request whose time has passed is invalid_transition');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3","role":"authenticated"}';
select throws_ok($$select public.accept_job('f0000000-0000-0000-0000-000000000020')$$, '42501', 'forbidden', 'accept_job: an inactive pro (deactivated after assignment) is forbidden');
reset role;
-- my_jobs
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select ok((select count(*) from public.my_jobs() where booking_id = 'f0000000-0000-0000-0000-000000000010') = 1, 'my_jobs: P1 sees an assigned job');
select is((select earnings_cents from public.my_jobs() where booking_id = 'f0000000-0000-0000-0000-000000000010'), 12615, 'my_jobs: earnings = price - commission');
select is((select zip from public.my_jobs() where booking_id = 'f0000000-0000-0000-0000-000000000010'), '33101', 'my_jobs: the zip, never the address');
select is((select county from public.my_jobs() where booking_id = 'f0000000-0000-0000-0000-000000000010'), 'miami_dade', 'my_jobs: the county from service_areas');
select is((select array_agg(a order by o) from (select a, o from pg_proc p, unnest(p.proargnames, p.proargmodes) with ordinality as u(a, m, o)
            where p.oid = 'public.my_jobs()'::regprocedure and m = 't') s) && array['address_line', 'access_notes', 'customer_id', 'property_id', 'stripe_payment_intent', 'booking_fee_cents'],
  false, 'my_jobs: no address, notes, customer id, property id, intent id or fee column');
select is((select count(*) from public.my_jobs() where booking_id = 'f0000000-0000-0000-0000-000000000013'), 1::bigint, 'my_jobs: a job 25 hours old is still listed (30-day look-back)');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select is((select count(*) from public.my_jobs() where booking_id = 'f0000000-0000-0000-0000-000000000010'), 0::bigint, 'my_jobs: another pro sees none of P1''s jobs');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select throws_ok($$select * from public.my_jobs()$$, '42501', 'forbidden', 'my_jobs: a plain user is forbidden');
reset role;
set local role anon;
select throws_ok($$select * from public.my_jobs()$$, '42501', null, 'my_jobs: anon cannot execute');
reset role;
-- get_job_access (fixed clock via offsets)
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select is((select address_line from public.get_job_access('f0000000-0000-0000-0000-000000000010')), '1 Ocean Dr', 'get_job_access: 3 hours before the start gives the address');
select is((select customer_name from public.get_job_access('f0000000-0000-0000-0000-000000000010')), 'Cora', 'get_job_access: and the customer''s chosen name');
select is((select access_notes from public.get_job_access('f0000000-0000-0000-0000-000000000010')), null, 'get_job_access: 3 hours before, the notes are still closed');
reset role;
select is((select count(*) from private.booking_events where action = 'read_access_notes'), 0::bigint, 'get_job_access: no audit row when no notes were returned');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select is((select access_notes from public.get_job_access('f0000000-0000-0000-0000-000000000011')), 'gate 5555', 'get_job_access: 1 hour before the start the notes open');
reset role;
select is((select count(*) from private.booking_events where action = 'read_access_notes' and booking_id = 'f0000000-0000-0000-0000-000000000011' and actor = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 1::bigint,
  'get_job_access: reading the notes wrote one read_access_notes audit row');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select is((select access_notes from public.get_job_access('f0000000-0000-0000-0000-000000000012')), null, 'get_job_access: 13 hours after the start the notes are closed again');
select throws_ok($$select * from public.get_job_access('f0000000-0000-0000-0000-000000000013')$$, 'P0002', 'not_found', 'get_job_access: 25 hours after the start: not_found');
select throws_ok($$select * from public.get_job_access('f0000000-0000-0000-0000-000000000014')$$, 'P0002', 'not_found', 'get_job_access: a requested (not accepted) job: not_found');
select throws_ok($$select * from public.get_job_access('f0000000-0000-0000-0000-000000000015')$$, 'P0002', 'not_found', 'get_job_access: a completed job: not_found');
select throws_ok($$select * from public.get_job_access('f0000000-0000-0000-0000-000000000016')$$, 'P0002', 'not_found', 'get_job_access: a cancelled job: not_found');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select throws_ok($$select * from public.get_job_access('f0000000-0000-0000-0000-000000000011')$$, 'P0002', 'not_found', 'get_job_access: another pro gets not_found');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select throws_ok($$select * from public.get_job_access('f0000000-0000-0000-0000-000000000011')$$, '42501', 'forbidden', 'get_job_access: the customer (role user) is forbidden');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select throws_ok($$select * from public.get_job_access('f0000000-0000-0000-0000-000000000011')$$, '42501', 'forbidden', 'get_job_access: a plain user is forbidden');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3","role":"authenticated"}';
select throws_ok($$select * from public.get_job_access('f0000000-0000-0000-0000-000000000019')$$, '42501', 'forbidden', 'get_job_access: an inactive pro is forbidden');
reset role;
set local role anon;
select throws_ok($$select * from public.get_job_access('f0000000-0000-0000-0000-000000000011')$$, '42501', null, 'get_job_access: anon cannot execute');
reset role;
-- start_job window
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select throws_ok($$select public.start_job('f0000000-0000-0000-0000-000000000010')$$, 'P0001', 'outside_job_window', 'start_job: 3 hours before the start is outside the window');
select throws_ok($$select public.start_job('f0000000-0000-0000-0000-000000000017')$$, 'P0001', 'outside_job_window', 'start_job: 5 hours after the start is outside the window');
select is(public.start_job('f0000000-0000-0000-0000-000000000011'), 'in_progress', 'start_job: 1 hour before the start works');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3","role":"authenticated"}';
select throws_ok($$select public.start_job('f0000000-0000-0000-0000-000000000019')$$, '42501', 'forbidden', 'start_job: an inactive pro is forbidden');
reset role;
-- complete_job
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select throws_ok($$select public.complete_job('f0000000-0000-0000-0000-000000000010')$$, '55000', 'invalid_transition', 'complete_job: from accepted is invalid_transition');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select throws_ok($$select public.complete_job('f0000000-0000-0000-0000-000000000011')$$, 'P0002', 'not_found', 'complete_job: another pro gets not_found');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3","role":"authenticated"}';
select throws_ok($$select public.complete_job('f0000000-0000-0000-0000-000000000019')$$, '42501', 'forbidden', 'complete_job: an inactive pro is forbidden');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select is(public.complete_job('f0000000-0000-0000-0000-000000000011'), 'completed', 'complete_job: from in_progress to completed');
reset role;
select is((select jobs_completed from public.pros where id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 41, 'complete_job: jobs_completed went up by one');
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-000000000011' and action = 'complete_job'), 1::bigint, 'complete_job: one audit row');
select results_eq($$select payment_status, captured_cents, captured_at from public.bookings where id = 'f0000000-0000-0000-0000-000000000011'$$,
  $$values ('unpaid'::text, null::int, null::timestamptz)$$, 'complete_job: no payment column changed (E4)');
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select throws_ok($$select public.complete_job('f0000000-0000-0000-0000-000000000011')$$, '42501', 'forbidden', 'complete_job: the customer is forbidden');
reset role;
-- release_job
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select is(public.release_job('f0000000-0000-0000-0000-000000000023'), 'released', 'release_job: declining a requested job');
select is(public.release_job('f0000000-0000-0000-0000-000000000024'), 'released', 'release_job: releasing an accepted job 8 days out');
select is(public.release_job('f0000000-0000-0000-0000-000000000025'), 'released', 'release_job: releasing an accepted job 10 hours out');
select throws_ok($$select public.release_job('f0000000-0000-0000-0000-000000000026')$$, '55000', 'invalid_transition', 'release_job: an in-progress job cannot be released');
reset role;
select is((select string_agg(action, ',' order by booking_id) from private.booking_events where action in ('decline_job', 'release_job', 'release_job_late')),
  'decline_job,release_job,release_job_late', 'release_job: decline_job, release_job and release_job_late audit rows (3 days out and 10 h out)');
select is((select count(*) from public.bookings where id in ('f0000000-0000-0000-0000-000000000023', 'f0000000-0000-0000-0000-000000000024', 'f0000000-0000-0000-0000-000000000025') and pro_id is null and status = 'requested' and pro_assigned_at is null), 3::bigint,
  'release_job: each is unassigned and requested again, pro_assigned_at cleared');
select is((select count(*) from public.bookings where id in ('f0000000-0000-0000-0000-000000000023', 'f0000000-0000-0000-0000-000000000024', 'f0000000-0000-0000-0000-000000000025') and pro_declined_at is not null), 3::bigint,
  'release_job: pro_declined_at is set on a decline and on both releases');
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is((select count(*) from public.bookings where id in ('f0000000-0000-0000-0000-000000000023', 'f0000000-0000-0000-0000-000000000024', 'f0000000-0000-0000-0000-000000000025') and pro_declined_at is not null and pro_id is null), 3::bigint,
  'the customer reads pro_declined_at on their own bookings (and no pro id says who declined)');
reset role;
select is((select pro_declined_at from public.bookings where id = 'f0000000-0000-0000-0000-000000000002'), null, 'a booking nobody declined ("any available pro") has pro_declined_at null');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select throws_ok($$select public.release_job('f0000000-0000-0000-0000-000000000026')$$, 'P0002', 'not_found', 'release_job: a stranger pro gets not_found');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3","role":"authenticated"}';
select lives_ok($$select public.release_job('f0000000-0000-0000-0000-000000000020')$$, 'release_job: an inactive pro can still hand a job back');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000023', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'), 'pro_unavailable', 'a pro who declined is not re-assigned by the customer');
reset role;
select set_config('request.jwt.claims', '', true);
select lives_ok($$update public.bookings set pro_id = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2' where id = 'f0000000-0000-0000-0000-000000000023'$$, 'but the lead can assign them again');
select is((select pro_declined_at from public.bookings where id = 'f0000000-0000-0000-0000-000000000023'), null, 'assigning a pro (here the lead) clears pro_declined_at');
update public.bookings set pro_declined_at = now() where id = 'f0000000-0000-0000-0000-000000000002';
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'), 'assigned', 'the customer picks another pro after a decline');
reset role;
select is((select pro_declined_at from public.bookings where id = 'f0000000-0000-0000-0000-000000000002'), null, 'assign_pro clears pro_declined_at');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select throws_ok($$update public.bookings set pro_declined_at = null$$, '42501', null, 'no client can write pro_declined_at');
reset role;

-- ================================================================ my_pro_status
set local role authenticated;
set local request.jwt.claims = '{"sub":"b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2","role":"authenticated"}';
select results_eq($$select role, application_status, active from public.my_pro_status()$$, $$values ('user'::text, 'submitted'::text, null::boolean)$$,
  'my_pro_status: a user with a new application');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select results_eq($$select role, application_status, active, background_check_status, payout_status, accepting_jobs, has_availability, payments_enabled from public.my_pro_status()$$,
  $$values ('pro'::text, null::text, true, 'passed'::text, 'pending'::text, true, true, false)$$, 'my_pro_status: a pro sees their own flags');
select is((select count(*) from public.my_pro_status()), 1::bigint, 'my_pro_status: always exactly the caller''s own row');
reset role;
set local role anon;
select throws_ok($$select * from public.my_pro_status()$$, '42501', null, 'my_pro_status: anon cannot execute');
reset role;

-- ================================================================ D11 flag and the payout rule
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m15')::timestamptz, null, true), null, 'flag off: a pro with payout_status pending is eligible');
update private.feature_flags set enabled = true where name = 'payments_enabled';
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m15')::timestamptz, null, true), 'payout', 'flag on: payout_status must be enabled');
update public.pros set payout_status = 'enabled' where id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1';
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m15')::timestamptz, null, true), null, 'flag on: an enabled payout passes');
update public.pros set payout_status = 'pending' where id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select throws_ok($$select public.accept_job('f0000000-0000-0000-0000-000000000021')$$, null, 'payment_required', 'flag on: accept_job on an unsecured request is payment_required');
reset role;
update private.feature_flags set enabled = false where name = 'payments_enabled';
alter table private.feature_flags disable trigger feature_flags_guard;
delete from private.feature_flags;
alter table private.feature_flags enable trigger feature_flags_guard;
select is(public.pro_block_reason('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m15')::timestamptz, null, true), 'payout', 'a missing flag row reads as on: payout');

-- ================================================================ constants and catch-alls
select results_eq($$select job_minutes, notes_before_minutes, notes_after_minutes, access_ends_hours, start_before_minutes, start_after_minutes,
                          reapply_days, application_retention_days, stuck_request_hours from private.provider_rules()$$,
  $$values (180, 120, 720, 24, 120, 240, 30, 90, 12)$$, 'provider_rules(): the confirmed constants, in one place');
select ok(not has_function_privilege('anon', 'private.provider_rules()', 'execute') and not has_function_privilege('authenticated', 'private.provider_rules()', 'execute'),
  'no client role can execute provider_rules()');
select is((select array_agg(m[1] order by m[1]) from regexp_matches(pg_get_constraintdef(
              (select c.oid from pg_constraint c where c.conrelid = 'public.pros'::regclass and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%languages%')),
              '''([a-z]{2})''::text', 'g') m),
  (select array_agg(l order by l) from unnest((select languages from private.provider_rules())) l), 'the language list in the pros CHECK matches provider_rules()');
select is((select array_agg(m[1] order by m[1]) from regexp_matches(pg_get_constraintdef(
              (select c.oid from pg_constraint c where c.conrelid = 'public.pro_applications'::regclass and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%languages%')),
              '''([a-z]{2})''::text', 'g') m),
  (select array_agg(l order by l) from unnest((select languages from private.provider_rules())) l), 'the language list in the pro_applications CHECK matches provider_rules()');
select is((select coalesce(array_agg(p.proname::text order by p.proname), '{}') from pg_proc p
            where p.pronamespace = 'private'::regnamespace and p.proname in ('check_booking_pro', 'check_pro_zips', 'check_pro_availability', 'check_pro_application')),
  array['check_booking_pro', 'check_pro_application', 'check_pro_availability', 'check_pro_zips'], 'the four original trigger functions exist in private');
select is((select count(*) from information_schema.role_table_grants where table_schema = 'public' and grantee = 'anon'
            and table_name in ('pro_applications', 'pro_availability') ), 0::bigint, 'anon holds no grant on pro_applications or pro_availability');
select is((select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('service_areas', 'pro_services', 'pro_availability', 'pro_applications') and c.relrowsecurity), 4::bigint,
  'RLS is on for all four new tables');
-- ================================================================ Wave 4 fix round
-- Counter state for the rate-limit cases: seconds-aligned windows exactly as private.rate_limit_hit() computes them.
select set_config('request.jwt.claims', '', true);      -- the lead's SQL: no identity, whatever the sections above left behind
select set_config('t.hour', to_timestamp(floor(extract(epoch from now()) / 3600) * 3600)::text, true);
select set_config('t.day',  to_timestamp(floor(extract(epoch from now()) / 86400) * 86400)::text, true);
-- Baseline for these cases: payments OFF (the earlier section left the flag row missing, which reads as on).
insert into private.feature_flags (name, enabled) values ('payments_enabled', false);

-- ---- W4-3: audit of every pro change, db_user, the RPC flag
select is((select count(*) from private.booking_events where action like 'direct\_%'), 0::bigint,
  'W4-3: no direct_* audit row so far: every RPC in this file (assign_pro, release_job) set the flag and wrote its own row');
select set_config('cleanconnect.rpc_audited', 'on', true);
update public.bookings set pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1' where id = 'f0000000-0000-0000-0000-000000000002';
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-000000000002' and action like 'lead\_%'), 0::bigint,
  'W4-3: with the RPC flag on, the trigger writes no duplicate audit row');
select is(current_setting('cleanconnect.rpc_audited', true), 'off', 'W4-3: the flag is one-shot (the trigger switched it off)');
update public.bookings set pro_id = null where id = 'f0000000-0000-0000-0000-000000000002';
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-000000000002' and action = 'lead_unassign_pro'
            and from_status = 'requested' and to_status = 'requested' and db_user = session_user), 1::bigint,
  'W4-3: the next change is audited again (lead_unassign_pro, with db_user)');
select set_config('request.jwt.claims', '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}', true);
update public.bookings set pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1' where id = 'f0000000-0000-0000-0000-000000000002';
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-000000000002' and action = 'direct_assign_pro'
            and actor = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1'), 1::bigint,
  'W4-3: a pro change with a user identity but no RPC flag is audited as direct_assign_pro with that actor');
update public.bookings set pro_id = null where id = 'f0000000-0000-0000-0000-000000000002';
select set_config('request.jwt.claims', '', true);
select is((select count(*) from private.booking_events where action like 'direct\_%'), 2::bigint, 'W4-3: and nothing else produced a direct_* row');

-- ---- W4-4: at most 5 customer assignments per booking (booking 4 = property e2, Monday 10:00; P7 is free then)
insert into private.booking_events (booking_id, actor, action, from_status, to_status)
select 'f0000000-0000-0000-0000-000000000004', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'assign_pro', 'requested', 'requested' from generate_series(1, 4);
delete from private.rate_counters;
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000004', 'a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8'), 'assigned', 'W4-4: the 5th assignment is allowed');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000004', 'a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8'), 'assigned', 'W4-4: repeating the same pro stays idempotent at the cap');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000004', 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7'), 'assignment_limit', 'W4-4: the 6th assignment is assignment_limit');
reset role;
update public.bookings set pro_id = 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7' where id = 'f0000000-0000-0000-0000-000000000004';
select is((select pro_id from public.bookings where id = 'f0000000-0000-0000-0000-000000000004'), 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7'::uuid, 'W4-4: the cap binds the customer, not the lead');

-- ---- W4-4 and unassign_pro: unassign_pro events do not count toward max_assignments (only assign_pro and reassign_pro do).
-- Booking a7 (property e1, Monday 12:00; P7 is free then) starts with 4 assign_pro and 3 unassign_pro rows.
-- If the unassigns counted, 4 + 3 = 7 >= 5 and the next assign would be assignment_limit.
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, pro_assigned_at)
values ('f0000000-0000-0000-0000-0000000000a7', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', null, 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz + interval '2 hours', 'requested', 14500, 1015, 1885, null);
insert into private.booking_events (booking_id, actor, action, from_status, to_status)
select 'f0000000-0000-0000-0000-0000000000a7', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', a, 'requested', 'requested'
  from unnest(array['assign_pro', 'unassign_pro', 'assign_pro', 'unassign_pro', 'assign_pro', 'unassign_pro', 'assign_pro']) a;
delete from private.rate_counters;
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-0000000000a7', 'a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8'), 'assigned', 'unassign_pro vs cap: the 5th assignment is allowed after 4 assigns and 3 unassigns (unassigns do not count)');
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a7'), 'unassigned', 'unassign_pro vs cap: the customer unassigns again');
select is(public.assign_pro('f0000000-0000-0000-0000-0000000000a7', 'a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8'), 'assignment_limit', 'unassign_pro vs cap: a 6th assignment is assignment_limit (the cap counts assign_pro rows only)');
reset role;
select is((select count(*) filter (where action in ('assign_pro', 'reassign_pro')) * 100 + count(*) filter (where action = 'unassign_pro')
             from private.booking_events where booking_id = 'f0000000-0000-0000-0000-0000000000a7'), 504::bigint,
  'unassign_pro vs cap: 5 assign rows and 4 unassign rows, the refused 6th wrote none');
delete from private.rate_counters;

-- ---- W4-1: rate limit, 60 per hour and 300 per day per user, one shared budget
delete from private.rate_counters;
insert into private.rate_counters (user_id, scope, window_start, calls) values ('c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'hour', current_setting('t.hour')::timestamptz, 59);
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select lives_ok($$select count(*) from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz)$$, 'W4-1: the 60th call in the hour works');
select throws_ok($$select count(*) from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz)$$, 'P0001', 'rate_limited', 'W4-1: the 61st list_available_pros call is rate_limited');
select throws_ok($$select public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1')$$, 'P0001', 'rate_limited', 'W4-1: assign_pro shares the same budget');
reset role;
select is((select calls from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'hour'), 60, 'W4-1: refused calls do not push the counter past the limit');
select is((select calls from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'day'), 1, 'W4-1: the day counter counted only the one completed call');
set local role authenticated;
set local request.jwt.claims = '{"sub":"b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1","role":"authenticated"}';
select throws_ok($$select count(*) from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz)$$, 'P0002', 'not_found', 'W4-1: another user is not affected (gets the normal not_found)');
reset role;
delete from private.rate_counters;
insert into private.rate_counters (user_id, scope, window_start, calls) values ('c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'day', current_setting('t.day')::timestamptz, 299);
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select lives_ok($$select count(*) from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz)$$, 'W4-1: the 300th call in the day works');
select throws_ok($$select count(*) from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz)$$, 'P0001', 'rate_limited', 'W4-1: the 301st call in the day is rate_limited');
reset role;
delete from private.rate_counters;
insert into private.rate_counters (user_id, scope, window_start, calls) values
  ('c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'hour', current_setting('t.hour')::timestamptz - interval '1 hour', 60),
  ('c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'day',  current_setting('t.day')::timestamptz - interval '3 days', 300);
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select lives_ok($$select count(*) from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz)$$, 'W4-1: a full previous window does not count in the new one');
select throws_ok($$select count(*) from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', now() - interval '1 hour')$$, '22023', 'invalid_input', 'W4-1: (setup) an invalid call is refused as usual');
reset role;
select is((select calls from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'hour' and window_start = current_setting('t.hour')::timestamptz), 1,
  'W4-1: list_available_pros still raises on a refusal (it returns a table), so only its completed call is counted; assign_pro refusals ARE counted (below)');
select is((select count(*) from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and window_start < now() - interval '2 days'), 0::bigint,
  'W4-1: the caller''s counters older than two days were deleted');
select ok(not has_table_privilege('authenticated', 'private.rate_counters', 'select') and not has_table_privilege('anon', 'private.rate_counters', 'insert')
          and not has_function_privilege('authenticated', 'private.rate_limit_hit(uuid)', 'execute') and not has_function_privilege('anon', 'private.rate_limit_hit(uuid)', 'execute'),
  'W4-1: no client role can touch the counters or call rate_limit_hit()');
select results_eq($$select rate_per_hour, rate_per_day, max_assignments, reserved_names from private.provider_rules()$$,
  $$values (60, 300, 5, array['cleanconnect', 'support', 'admin', 'staff', 'official', 'moderator', 'verified'])$$, 'provider_rules(): the rate limits, the assignment cap and the reserved words');
delete from private.rate_counters;

-- ---- W4-1 (Lloyd): failed assign_pro attempts consume budget. Refusals are returned as words, so the increment commits.
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'), 'pro_unavailable', 'W4-1: a refused probe returns the word (no error)');
select is(public.assign_pro(null, 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'invalid_input', 'W4-1: invalid input is returned as a word');
select is(public.assign_pro('f0000000-0000-0000-0000-0000000000ff', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'), 'not_found', 'W4-1: a booking that is not yours is returned as not_found');
reset role;
select is((select calls from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'hour'), 3, 'W4-1: three failed probes counted in the hour window');
select is((select calls from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'day'), 3, 'W4-1: and in the day window');
update private.rate_counters set calls = 58 where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'hour';
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'), 'pro_unavailable', 'W4-1: failed probe 59 is answered');
select is(public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'), 'pro_unavailable', 'W4-1: failed probe 60 is answered');
select throws_ok($$select public.assign_pro('f0000000-0000-0000-0000-000000000002', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3')$$, 'P0001', 'rate_limited', 'W4-1: failed probes alone exhaust the budget: the 61st call is rate_limited');
reset role;
select is((select calls from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'hour'), 60, 'W4-1: the counter sits at the limit');
delete from private.rate_counters;

-- ---- W4-10: the scheduled prune (private.prune_counters). Run here as the owner, as pg_cron or the lead would.
insert into private.rate_counters (user_id, scope, window_start, calls) values
  ('c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'hour', now() - interval '4 days', 7),
  ('c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'day',  now() - interval '3 days', 9),
  ('c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'hour', current_setting('t.hour')::timestamptz, 2);
insert into private.pro_name_changes (pro_id, old_name, new_name, created_at) values
  ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'Old', 'Older',  now() - interval '400 days'),
  ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'Mid', 'Newer',  now() - interval '300 days');
select is(private.prune_counters(), 3, 'W4-10: prune deletes 2 old counters and 1 name change older than a year');
select is((select count(*) from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1'), 1::bigint, 'W4-10: the current counter stays');
select is((select count(*) from private.pro_name_changes where old_name = 'Mid' and new_name = 'Newer'), 1::bigint, 'W4-10: a 300-day-old name change stays');
select is((select count(*) from private.pro_name_changes where old_name = 'Old'), 0::bigint, 'W4-10: the 400-day-old name change is gone');
select is(private.prune_counters(), 0, 'W4-10: a second run deletes nothing');
select ok(not has_function_privilege('anon', 'private.prune_counters()', 'execute') and not has_function_privilege('authenticated', 'private.prune_counters()', 'execute')
          and not (select p.prosecdef from pg_proc p where p.oid = 'private.prune_counters()'::regprocedure),
  'W4-10: prune_counters is security invoker and no client role can execute it');
delete from private.rate_counters;
select ok(not (select p.prosecdef from pg_proc p where p.oid = 'private.check_pro_zips()'::regprocedure)
      and not (select p.prosecdef from pg_proc p where p.oid = 'private.check_pro_availability()'::regprocedure)
      and (select p.prosecdef from pg_proc p where p.oid = 'private.check_pro_name()'::regprocedure)
      and (select p.prosecdef from pg_proc p where p.oid = 'private.check_pro_application()'::regprocedure)
      and (select p.prosecdef from pg_proc p where p.oid = 'private.check_booking_pro()'::regprocedure),
  'W4-9: zips and availability triggers are invoker; name, application and booking-pro triggers stay definer (they read private.*)');

-- ---- W4-8: reserved words in public_name, and the audit of name changes
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select throws_ok($$update public.pros set public_name = 'CleanConnect'$$, '22023', 'invalid_input', 'W4-8: "CleanConnect" is reserved');
select throws_ok($$update public.pros set public_name = 'clean connect'$$, '22023', 'invalid_input', 'W4-8: "clean connect" (spaces) is reserved');
select throws_ok($$update public.pros set public_name = 'Clean-Connect Team'$$, '22023', 'invalid_input', 'W4-8: the brand inside a longer name is reserved');
select throws_ok($$update public.pros set public_name = '  ADMIN '$$, '22023', 'invalid_input', 'W4-8: "  ADMIN " is reserved (case and spaces)');
select throws_ok($$update public.pros set public_name = 'Support'$$, '22023', 'invalid_input', 'W4-8: "Support" is reserved');
select throws_ok($$update public.pros set public_name = 'Official'$$, '22023', 'invalid_input', 'W4-8: "Official" is reserved');
select throws_ok($$update public.pros set public_name = 'S t a f f'$$, '22023', 'invalid_input', 'W4-8: "S t a f f" is reserved (whole name, spaces removed)');
select throws_ok($$update public.pros set public_name = 'Ana (Staff)'$$, '22023', 'invalid_input', 'W4-8: a reserved word as a separate word is reserved');
select lives_ok($$update public.pros set public_name = 'Stafford'$$, 'W4-8: "Stafford" (a real surname that contains "staff") is allowed');
select lives_ok($$update public.pros set public_name = 'Padmini K.'$$, 'W4-8: "Padmini K." (contains "admin") is allowed');
select lives_ok($$update public.pros set public_name = 'Padmini K.'$$, 'W4-8: setting the same name again is fine');
reset role;
select is((select count(*) from private.pro_name_changes where pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1' and old_name = 'Ana R.' and new_name = 'Stafford'
            and actor = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1' and db_user = session_user), 1::bigint, 'W4-8: a name change by the pro is audited with old, new and actor');
select is((select count(*) from private.pro_name_changes where pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1' and new_name = 'Padmini K.'), 1::bigint, 'W4-8: an unchanged name writes no audit row');
select is((select count(*) from private.pro_name_changes where pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1' and old_name is null and new_name = 'Ana R.'), 1::bigint, 'W4-8: the first name (the insert) is audited too');
select set_config('request.jwt.claims', '', true);
update public.pros set public_name = 'Ana R.' where id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1';
select is((select count(*) from private.pro_name_changes where pro_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1' and new_name = 'Ana R.' and old_name = 'Padmini K.' and actor is null), 1::bigint, 'W4-8: the lead''s change is audited with a null actor');
select throws_ok($$insert into public.pros (id, public_name) values ('b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1', 'Admin')$$, '22023', 'invalid_input', 'W4-8: the lead cannot insert a reserved name by accident either');
select ok(not has_table_privilege('authenticated', 'private.pro_name_changes', 'select') and not has_table_privilege('anon', 'private.pro_name_changes', 'select'), 'W4-8: clients cannot read the name audit');

-- ---- F12: a pro with no public_name is never listed or assigned by a customer (the lead and accept_job are unaffected)
update public.pros set public_name = null where id = 'a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8';
select is(public.pro_block_reason('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, true), 'inactive', 'F12: a nameless pro is not eligible for a customer (listing and assign_pro)');
select is(public.pro_block_reason('a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8', 'e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz, null, false), null, 'F12: but the trust rules alone pass (the lead may assign; accept_job still works)');
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is((select count(*) from public.list_available_pros('e1000000-0000-0000-0000-0000000000e1', 'standard', current_setting('t.m10')::timestamptz) where pro_id = 'a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8'), 0::bigint, 'F12: list_available_pros skips the nameless pro');
reset role;
update public.pros set public_name = 'Hana K.' where id = 'a8a8a8a8-a8a8-a8a8-a8a8-a8a8a8a8a8a8';

-- ---- cases 22 to 26 (Penny, docs/specs/booking-expiry.md section 6.1): accept_job step 6b
-- P1b (a2) has payout_status 'pending'. Secured bookings assigned to it, inserted as the owner (an insert does not fire the pro trigger).
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, pro_assigned_at, payment_secured_at) values
  ('f0000000-0000-0000-0000-000000000031', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '41 days', 'requested', 14500, 1015, 1885, now(), now()),
  ('f0000000-0000-0000-0000-000000000032', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '42 days', 'requested', 14500, 1015, 1885, now(), now()),
  ('f0000000-0000-0000-0000-000000000033', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '43 days', 'requested', 14500, 1015, 1885, now(), now()),
  ('f0000000-0000-0000-0000-000000000034', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '44 days', 'requested', 14500, 1015, 1885, now(), null);
-- 25 (flag still off): the payout rule is not applied while payments are off
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select is(public.accept_job('f0000000-0000-0000-0000-000000000031'), 'accepted', 'case 25: payments off: a payout-pending pro accepts (the rule is not applied)');
reset role;
update private.feature_flags set enabled = true where name = 'payments_enabled';
-- 22: on, secured, payout not enabled
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select throws_ok($$select public.accept_job('f0000000-0000-0000-0000-000000000032')$$, 'P0001', 'pro_unavailable', 'case 22: payments on, secured, payout not enabled: pro_unavailable');
-- 26: the unsecured booking says payment_required first
select throws_ok($$select public.accept_job('f0000000-0000-0000-0000-000000000034')$$, null, 'payment_required', 'case 26: an unsecured booking and a payout-disabled pro: payment_required comes first');
reset role;
select is((select status from public.bookings where id = 'f0000000-0000-0000-0000-000000000032'), 'requested', 'case 22: the refused booking is unchanged');
-- 23: payout enabled, but paused: accepted (schedule rules are not applied)
update public.pros set payout_status = 'enabled', accepting_jobs = false where id = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select is(public.accept_job('f0000000-0000-0000-0000-000000000032'), 'accepted', 'case 23: payments on, payout enabled, paused and outside hours: accepted');
reset role;
-- 24: deactivated after assignment: forbidden (B8) before anything else
update public.pros set active = false where id = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","role":"authenticated"}';
select throws_ok($$select public.accept_job('f0000000-0000-0000-0000-000000000033')$$, '42501', 'forbidden', 'case 24: a pro deactivated after assignment gets forbidden');
reset role;
select is((select status from public.bookings where id = 'f0000000-0000-0000-0000-000000000033'), 'requested', 'case 24: and the booking is unchanged');
update public.pros set active = true, accepting_jobs = true, payout_status = 'pending' where id = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2';

-- ---- W4-11: no public function takes a payments-flag argument (the flag is read inside, never passed in)
select is((select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
            and exists (select 1 from generate_subscripts(p.proargnames, 1) i
                         where p.proargnames[i] ~* '(payment|flag|enabled)' and coalesce(p.proargmodes[i], 'i') in ('i', 'b', 'v'))), 0::bigint,
  'W4-11: no public function takes an argument named like a payments flag (my_pro_status may return one)');
select ok((select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
            and exists (select 1 from unnest(coalesce(p.proargnames, '{}'::text[])) a where a ~* 'booking')) > 0, 'W4-11: (control) the same scan does see argument names');
select is((select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
            and exists (select 1 from unnest(coalesce(p.proargtypes::oid[], '{}'::oid[])) t where t = 'boolean'::regtype::oid and p.proname not in ('pro_block_reason'))), 0::bigint,
  'W4-11: no public function other than pro_block_reason takes a boolean argument');

-- ================================================================ unassign_pro ("Any available pro" in the choose-a-pro sheet)
-- Fixtures (as the owner): a1 pending with P1, a2 accepted by P1, a3 pending and already unassigned, a4 pending with P1b and
-- a pro_declined_at already set (an earlier decline), a5 pending with P1 and owned by the stranger S, a6 pending with P1b.
reset role;
delete from private.rate_counters;
insert into public.bookings (id, customer_id, pro_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents, pro_assigned_at, pro_declined_at) values
  ('f0000000-0000-0000-0000-0000000000a1', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '30 days', 'requested', 14500, 1015, 1885, now(), null),
  ('f0000000-0000-0000-0000-0000000000a2', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '31 days', 'accepted',  14500, 1015, 1885, now(), null),
  ('f0000000-0000-0000-0000-0000000000a3', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', null, 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '32 days', 'requested', 14500, 1015, 1885, null, null),
  ('f0000000-0000-0000-0000-0000000000a4', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '33 days', 'requested', 14500, 1015, 1885, now(), now() - interval '1 day'),
  ('f0000000-0000-0000-0000-0000000000a6', 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'e1000000-0000-0000-0000-0000000000e1', 'standard', now() + interval '35 days', 'requested', 14500, 1015, 1885, now(), null),
  ('f0000000-0000-0000-0000-0000000000a5', 'b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'e4000000-0000-0000-0000-0000000000e4', 'standard', now() + interval '34 days', 'requested', 14500, 1015, 1885, now(), null);
select is((select count(*) from private.booking_events where booking_id in ('f0000000-0000-0000-0000-0000000000a1', 'f0000000-0000-0000-0000-0000000000a2', 'f0000000-0000-0000-0000-0000000000a3', 'f0000000-0000-0000-0000-0000000000a4', 'f0000000-0000-0000-0000-0000000000a5')), 0::bigint, 'unassign_pro: (setup) the fixtures wrote no audit rows (insert, not update)');
select ok(has_function_privilege('authenticated', 'public.unassign_pro(uuid)', 'execute') and not has_function_privilege('anon', 'public.unassign_pro(uuid)', 'execute')
          and not has_function_privilege('public', 'public.unassign_pro(uuid)', 'execute'), 'unassign_pro: authenticated only (anon and PUBLIC have no execute)');
select ok((select p.prosecdef and coalesce(p.proconfig, '{}') @> array['search_path=""'] from pg_proc p where p.oid = 'public.unassign_pro(uuid)'::regprocedure), 'unassign_pro: security definer with an empty search_path');
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
-- c1 calls, counted against the budget: 1 ok, 2 idempotent, 3 accepted, 4 null, 5 no such booking, 6 declined-keeps-flag, 7 already unassigned
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a1'), 'unassigned', 'unassign_pro: the owner sends a pending assigned booking back to the queue');
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a1'), 'unassigned', 'unassign_pro: calling again is idempotent');
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a2'), 'invalid_transition', 'unassign_pro: an accepted booking is invalid_transition');
select is(public.unassign_pro(null), 'invalid_input', 'unassign_pro: a null booking id is invalid_input (a returned word)');
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000ff'), 'not_found', 'unassign_pro: no such booking is not_found');
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a4'), 'unassigned', 'unassign_pro: a booking that was declined before can be unassigned too');
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a3'), 'unassigned', 'unassign_pro: a booking that never had a pro answers unassigned');
select is(public.unassign_pro('f0000000-0000-0000-0000-000000000006'), 'invalid_transition', 'unassign_pro: a cancelled booking is invalid_transition');
reset role;
select is((select pro_id from public.bookings where id = 'f0000000-0000-0000-0000-0000000000a1'), null, 'unassign_pro: pro_id is null');
select is((select pro_assigned_at from public.bookings where id = 'f0000000-0000-0000-0000-0000000000a1'), null, 'unassign_pro: pro_assigned_at is cleared');
select is((select status from public.bookings where id = 'f0000000-0000-0000-0000-0000000000a1'), 'requested', 'unassign_pro: the status stays requested');
select is((select pro_declined_at from public.bookings where id = 'f0000000-0000-0000-0000-0000000000a1'), null, 'unassign_pro: pro_declined_at is NOT set (this is not a decline)');
select ok((select pro_id is null and pro_declined_at is not null and pro_assigned_at is null from public.bookings where id = 'f0000000-0000-0000-0000-0000000000a4'), 'unassign_pro: an earlier pro_declined_at is left as it was');
select is((select pro_id from public.bookings where id = 'f0000000-0000-0000-0000-0000000000a2'), 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'::uuid, 'unassign_pro: the refused accepted booking keeps its pro');
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-0000000000a1' and action = 'unassign_pro'
            and actor = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and from_status = 'requested' and to_status = 'requested' and db_user = session_user), 1::bigint,
  'unassign_pro: exactly one unassign_pro audit row (actor = caller, requested -> requested)');
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-0000000000a1'), 1::bigint,
  'unassign_pro: no second row from the trigger (one-shot flag), and none for the idempotent repeat');
select is((select count(*) from private.booking_events where booking_id in ('f0000000-0000-0000-0000-0000000000a2', 'f0000000-0000-0000-0000-0000000000a3', 'f0000000-0000-0000-0000-000000000006')), 0::bigint,
  'unassign_pro: refusals and the no-op write no audit row');
select is((select count(*) from private.booking_events where booking_id = 'f0000000-0000-0000-0000-0000000000a4' and action = 'unassign_pro'), 1::bigint, 'unassign_pro: the declined-before booking got its audit row');
select is((select calls from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'hour'), 8, 'unassign_pro: all 8 calls (successes, no-ops and refusals) counted in the hour window');
select is((select calls from private.rate_counters where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'day'), 8, 'unassign_pro: and in the day window');
-- the shared budget: at 60 per hour the 61st call raises rate_limited, and assign_pro and unassign_pro draw on the same counter
update private.rate_counters set calls = 59 where user_id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1' and scope = 'hour';
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a3'), 'unassigned', 'unassign_pro: the 60th call of the hour is answered');
select throws_ok($$select public.unassign_pro('f0000000-0000-0000-0000-0000000000a6')$$, 'P0001', 'rate_limited', 'unassign_pro: the 61st call is rate_limited (same budget as assign_pro and list_available_pros)');
reset role;
select is((select pro_id from public.bookings where id = 'f0000000-0000-0000-0000-0000000000a6'), 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'::uuid, 'unassign_pro: a rate_limited call changed nothing');
-- stranger, the assigned pro, anon (fresh budget)
delete from private.rate_counters;
set local role authenticated;
set local request.jwt.claims = '{"sub":"b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5","role":"authenticated"}';
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a6'), 'not_found', 'unassign_pro: another customer gets not_found for someone else''s booking');
set local request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","role":"authenticated"}';
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a6'), 'not_found', 'unassign_pro: the assigned pro cannot unassign themself (not_found)');
set local request.jwt.claims = '{"sub":"c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1","role":"authenticated"}';
select is(public.unassign_pro('f0000000-0000-0000-0000-0000000000a5'), 'not_found', 'unassign_pro: the owner cannot unassign a stranger''s booking (not_found)');
reset role;
select is((select count(*) from public.bookings where id in ('f0000000-0000-0000-0000-0000000000a6', 'f0000000-0000-0000-0000-0000000000a5') and pro_id is not null), 2::bigint, 'unassign_pro: the refused callers changed nothing');
set local role anon;
select throws_ok($$select public.unassign_pro('f0000000-0000-0000-0000-0000000000a6')$$, '42501', null, 'unassign_pro: anon cannot execute it');
reset role;
delete from private.rate_counters;

-- ---- F10, F16 and the SQLSTATE of the re-apply word
select ok(exists (select 1 from pg_indexes where schemaname = 'private' and tablename = 'booking_events' and indexdef like '%(booking_id)%'), 'F10: booking_events is indexed on booking_id');
select * from finish();
rollback;
