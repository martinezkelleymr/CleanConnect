-- Phase 1: service_prices, pros and properties (grants and RLS). Roles: anon, owner, stranger, pro.
begin;
select plan(46);

-- Fixtures, seeded as the database owner (no service_role exists, D6).
-- A = customer and property owner, B = stranger customer, P = active pro, Q = inactive pro.
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'a@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'b@example.test'),
  ('33333333-3333-3333-3333-333333333333', 'p@example.test'),
  ('44444444-4444-4444-4444-444444444444', 'q@example.test');
update public.profiles set role = 'pro' where id in ('33333333-3333-3333-3333-333333333333', '44444444-4444-4444-4444-444444444444');
insert into public.pros (id, bio, service_zips, active, stripe_account_id, background_check_status, payout_status) values
  ('33333333-3333-3333-3333-333333333333', 'P bio', '{33101}', true,  'acct_secret_p', 'passed', 'enabled'),
  ('44444444-4444-4444-4444-444444444444', 'Q bio', '{33301}', false, 'acct_secret_q', 'pending', 'pending');
insert into public.properties (id, owner_id, kind, address_line, zip, beds, baths, access_notes) values
  ('a0000000-0000-0000-0000-00000000000a', '11111111-1111-1111-1111-111111111111', 'home', '1 Ocean Dr', '33139', 3, 2, 'lockbox 1234'),
  ('b0000000-0000-0000-0000-00000000000b', '22222222-2222-2222-2222-222222222222', 'home', '2 Palm Ave', '33301', 1, 1, 'gate code 9999');

-- ---------------------------------------------------------------- service_prices
select is((select count(*) from public.service_prices where not is_test_value), 0::bigint,
  'every seeded price is marked is_test_value (placeholders, not real prices)');
select is((select count(*) from public.service_prices where active), 6::bigint, 'the owner sees 6 active seed rows');

set local role anon;
select is((select count(*) from public.service_prices), 6::bigint, 'anon reads the active prices only (the inactive one is hidden)');
select throws_ok($$update public.service_prices set price_cents = 1$$, '42501', null, 'anon cannot update prices');
select throws_ok($$insert into public.service_prices (code, kind, price_cents) values ('x', 'service', 1)$$, '42501', null,
  'anon cannot insert prices');
select throws_ok($$delete from public.service_prices$$, '42501', null, 'anon cannot delete prices');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select is((select count(*) from public.service_prices), 6::bigint, 'a signed-in user reads the active prices only');
select throws_ok($$update public.service_prices set price_cents = 1$$, '42501', null, 'a signed-in user cannot update prices');
select throws_ok($$insert into public.service_prices (code, kind, price_cents) values ('x', 'service', 1)$$, '42501', null,
  'a signed-in user cannot insert prices');
select throws_ok($$delete from public.service_prices$$, '42501', null, 'a signed-in user cannot delete prices');
reset role;

-- ---------------------------------------------------------------- pros
set local role anon;
select is((select count(*) from public.pros), 1::bigint, 'anon sees active pros only');
select is((select bio from public.pros), 'P bio', 'anon reads the public columns of an active pro');
select throws_ok($$select stripe_account_id from public.pros$$, '42501', null, 'anon cannot read stripe_account_id');
select throws_ok($$select background_check_status from public.pros$$, '42501', null, 'anon cannot read background_check_status');
select throws_ok($$select payout_status from public.pros$$, '42501', null, 'anon cannot read payout_status');
select throws_ok($$select * from public.pros$$, '42501', null, 'select * fails for anon: clients must name the public columns');
select throws_ok($$update public.pros set bio = 'x'$$, '42501', null, 'anon cannot update pros');
select throws_ok($$insert into public.pros (id) values ('11111111-1111-1111-1111-111111111111')$$, '42501', null, 'anon cannot insert pros');
reset role;

-- A stranger (customer B) sees the same public view.
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select is((select count(*) from public.pros), 1::bigint, 'a stranger sees active pros only');
select throws_ok($$select stripe_account_id from public.pros$$, '42501', null, 'a stranger cannot read stripe_account_id');
select throws_ok($$insert into public.pros (id) values ('22222222-2222-2222-2222-222222222222')$$, '42501', null,
  'a customer cannot make themselves a pro (no insert grant)');
reset role;

-- Pro Q (inactive) sees own row plus the active pro.
set local role authenticated;
set local request.jwt.claims = '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated"}';
select is((select count(*) from public.pros), 2::bigint, 'a pro sees their own row even when inactive, plus active pros');
select is((select count(*) from public.pros where id = '44444444-4444-4444-4444-444444444444'), 1::bigint, 'the pro''s own row is readable');
select lives_ok($$update public.pros set bio = 'Q new bio', service_zips = '{33301,33304}'$$, 'a pro can edit bio and service_zips');
select throws_ok($$update public.pros set rating = 5$$, '42501', null, 'a pro cannot update rating');
select throws_ok($$update public.pros set active = true$$, '42501', null, 'a pro cannot activate themselves');
select throws_ok($$update public.pros set stripe_account_id = 'acct_evil'$$, '42501', null, 'a pro cannot write stripe_account_id');
select throws_ok($$update public.pros set background_check_status = 'passed'$$, '42501', null, 'a pro cannot pass their own background check');
select throws_ok($$update public.pros set payout_status = 'enabled'$$, '42501', null, 'a pro cannot write payout_status');
select throws_ok($$select stripe_account_id from public.pros$$, '42501', null, 'a pro cannot read even their own stripe_account_id (no grant)');
select throws_ok($$delete from public.pros$$, '42501', null, 'a pro cannot delete pros rows');
select lives_ok($$update public.pros set bio = 'hijack' where id = '33333333-3333-3333-3333-333333333333'$$,
  'updating another pro''s row is not an error (0 rows)');
reset role;
select is((select bio from public.pros where id = '33333333-3333-3333-3333-333333333333'), 'P bio', 'the other pro''s bio did not change');

-- ---------------------------------------------------------------- properties
set local role anon;
select throws_ok($$select * from public.properties$$, '42501', null, 'anon has no access to properties');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select is((select count(*) from public.properties), 1::bigint, 'the owner sees only their own property');
select is((select access_notes from public.properties), 'lockbox 1234', 'the owner reads their access_notes');
select lives_ok($$insert into public.properties (kind, zip, beds, baths) values ('str', '33140', 2, 1)$$,
  'the owner inserts a property (owner_id defaults to the caller)');
select is((select count(*) from public.properties where owner_id = '11111111-1111-1111-1111-111111111111'), 2::bigint,
  'the new row belongs to the caller');
select throws_ok($$insert into public.properties (owner_id, beds) values ('22222222-2222-2222-2222-222222222222', 1)$$,
  '42501', null, 'the owner cannot create a property for someone else');
select throws_ok($$update public.properties set owner_id = '22222222-2222-2222-2222-222222222222'$$, '42501', null,
  'the owner cannot hand a property away (no owner_id update grant)');
select throws_ok($$update public.properties set zip = 'abc' where id = 'a0000000-0000-0000-0000-00000000000a'$$, '23514', null,
  'a bad zip is refused');
select lives_ok($$update public.properties set access_notes = 'new code 0000' where id = 'a0000000-0000-0000-0000-00000000000a'$$,
  'the owner edits access_notes');
reset role;

-- Stranger B and the pro P cannot see or change A's property.
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select is((select count(*) from public.properties where id = 'a0000000-0000-0000-0000-00000000000a'), 0::bigint,
  'a stranger cannot read another owner''s property');
select lives_ok($$delete from public.properties where id = 'a0000000-0000-0000-0000-00000000000a'$$,
  'a stranger deleting another owner''s property is not an error (0 rows)');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
select is((select count(*) from public.properties), 0::bigint,
  'a pro has no read path to properties (access_notes need a future job-window RPC)');
reset role;
select is((select access_notes from public.properties where id = 'a0000000-0000-0000-0000-00000000000a'), 'new code 0000',
  'the stranger''s delete and the owner''s notes edit left the row as expected');

select * from finish();
rollback;
