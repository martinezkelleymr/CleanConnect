-- Phase 1: profiles, the signup trigger, the role guard and the role audit (docs/06 section 3, docs/03 section 2).
begin;
select plan(31);

-- Sign-ups, as the Auth service inserts them (the owner role, like the dashboard SQL editor: no JWT claims).
insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'a@example.test',
   '{"role":"super_admin","full_name":"Mallory","locale":"es"}', '{"role":"super_admin"}'),   -- hostile metadata
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'b@example.test',
   jsonb_build_object('name', repeat('x', 200), 'locale', 'pt', 'role', 'host'), '{}'),
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'c@example.test', '{}', '{}'),
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'd@example.test', '{"full_name":""}', '{}');

select is((select role from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'user',
  'trigger ignores a role in user_metadata and app_metadata');
select is((select role from public.profiles where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 'user',
  'trigger ignores {"role":"host"}');
select is((select locale from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'es',
  'trigger copies a whitelisted locale');
select is((select display_name from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'Mallory',
  'trigger copies full_name');
select is((select char_length(display_name) from public.profiles where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 80,
  'trigger caps display_name at 80 characters');
select is((select locale from public.profiles where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 'en',
  'an unknown locale becomes en');
select is((select count(*) from public.profiles where id in
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'dddddddd-dddd-dddd-dddd-dddddddddddd')), 2::bigint,
  'sign-up with empty metadata still creates a profile (a failing trigger would block every sign-up)');
select is((select display_name from public.profiles where id = 'dddddddd-dddd-dddd-dddd-dddddddddddd'), null,
  'an empty name becomes null');
select ok(not has_function_privilege('anon', 'private.handle_new_user()', 'execute')
      and not has_function_privilege('authenticated', 'private.handle_new_user()', 'execute')
      and not has_schema_privilege('anon', 'private', 'usage')
      and not has_schema_privilege('authenticated', 'private', 'usage'),
  'client roles cannot call the trigger function or enter the private schema');

-- User A: own row only; cannot change role; can edit the two allowed columns.
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","role":"authenticated"}';
select is((select count(*) from public.profiles), 1::bigint, 'a user sees exactly one profile row (their own)');
select is((select count(*) from public.profiles where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0::bigint,
  'a user cannot read another user''s profile');
select lives_ok($$update public.profiles set display_name = 'Ana', locale = 'en'$$,
  'a user can edit display_name and locale on their own row');
select throws_ok($$update public.profiles set display_name = repeat('y', 81)$$, '23514', null,
  'display_name over 80 characters is refused');
select throws_ok($$update public.profiles set locale = 'fr'$$, '23514', null, 'an unknown locale is refused');
select throws_ok($$update public.profiles set role = 'super_admin' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$,
  '42501', null, 'a user cannot change their role (no column grant)');
select throws_ok($$update public.profiles set role = 'user'$$, '42501', null,
  'even writing the same role value fails: the column is not writable');
select lives_ok($$update public.profiles set display_name = 'hijack' where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'$$,
  'updating another user''s row is not an error (RLS filters it to 0 rows)');
select throws_ok($$insert into public.profiles (id) values (gen_random_uuid())$$, '42501', null,
  'a user cannot insert profile rows');
select throws_ok($$delete from public.profiles$$, '42501', null, 'a user cannot delete profile rows');
select throws_ok($$select * from private.role_changes$$, '42501', null, 'a user cannot read the role audit');

-- Layer 2: a careless security definer function that sets a role is stopped by the guard, inside the request.
reset role;
select is((select char_length(display_name) from public.profiles where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 80,
  'the other user''s row was not changed');
create function public.test_oops_set_role(r text) returns void
language plpgsql security definer set search_path = '' as $$
begin update public.profiles set role = r where id = auth.uid(); end $$;
grant execute on function public.test_oops_set_role(text) to authenticated;
set local role authenticated;
select throws_ok($$select public.test_oops_set_role('super_admin')$$, '42501', 'role_change_forbidden',
  'the guard trigger blocks a role change made through an RPC');
reset role;
-- Insert with a role other than user, while the request carries claims.
delete from public.profiles where id = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
select throws_ok($$insert into public.profiles (id, role) values ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'pro')$$,
  '42501', 'role_change_forbidden', 'the guard blocks an insert with a role other than user while claims are present');

-- anon: no grant at all.
set local role anon;
select throws_ok($$select * from public.profiles$$, '42501', null, 'anon has no access to profiles');
reset role;

-- A token without sub matches no row.
set local role authenticated;
set local request.jwt.claims = '{"role":"authenticated"}';
select is((select count(*) from public.profiles), 0::bigint, 'a token without sub sees no rows (auth.uid() is null)');
reset role;

-- The lead's way: SQL run as the owner with no claims (the SQL editor). Allowed, and audited exactly once.
set local request.jwt.claims = '';
select lives_ok($$update public.profiles set role = 'pro' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$,
  'a role change from the SQL editor (no claims) is allowed');
select is((select count(*) from private.role_changes
           where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and old_role = 'user' and new_role = 'pro'
             and changed_by = session_user), 1::bigint, 'the change wrote one audit row with old role, new role and session_user');
update public.profiles set role = 'pro' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
select is((select count(*) from private.role_changes where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 1::bigint,
  'writing the same role again adds no audit row');
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","role":"authenticated"}';
select is((select role from public.profiles), 'pro', 'a role granted by SQL is read back fresh, with no token refresh');
reset role;
set local request.jwt.claims = '';

-- Deleting the auth user removes the profile (the audit history stays).
delete from auth.users where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
select is((select count(*) from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 0::bigint,
  'deleting the auth user cascades to the profile');
select is((select count(*) from private.role_changes where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 1::bigint,
  'the audit history outlives the deleted user');

select * from finish();
rollback;
