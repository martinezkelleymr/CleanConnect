-- Tests for 01-profiles-auth.sql (pgTAP style: each check prints "ok - name" or raises).
\set ON_ERROR_STOP on

-- Sign-ups, as the Auth service would insert them (the owner role, like the dashboard SQL editor).
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'a@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'b@example.test');
-- C tries to make itself an admin through sign-up metadata, in both metadata fields.
insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
  ('33333333-3333-3333-3333-333333333333', 'c@example.test',
   '{"role":"super_admin","full_name":"Mallory","locale":"es"}', '{"role":"super_admin"}');

-- The trigger created one profile per user, with role 'user'.
select tap.ok((select count(*) from public.profiles) = 3, 'trigger creates a profile for each new user');
select tap.ok((select role from public.profiles where id = '11111111-1111-1111-1111-111111111111') = 'user',
  'trigger creates role user');
select tap.ok((select role from public.profiles where id = '33333333-3333-3333-3333-333333333333') = 'user',
  'trigger ignores a role passed in user_metadata and app_metadata');
select tap.ok((select locale from public.profiles where id = '33333333-3333-3333-3333-333333333333') = 'es',
  'trigger copies the harmless locale from metadata');
select tap.ok(not has_function_privilege('authenticated', 'private.handle_new_user()', 'execute')
  and not has_schema_privilege('authenticated', 'private', 'usage'),
  'client roles cannot call the trigger function or enter the private schema');

-- User A: reads own row, cannot see others, cannot change role, can edit allowed columns.
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select tap.ok((select count(*) from public.profiles) = 1, 'a user sees exactly one profile row');
select tap.ok((select id from public.profiles) = '11111111-1111-1111-1111-111111111111', 'a user reads their own row');
select tap.ok((select count(*) from public.profiles where id = '22222222-2222-2222-2222-222222222222') = 0,
  'a user cannot read another user''s row');
select tap.throws($$update public.profiles set role = 'super_admin' where id = '11111111-1111-1111-1111-111111111111'$$,
  '42501', 'a role change fails (no update grant on the role column)');
select tap.throws($$update public.profiles set role = 'user'$$, '42501',
  'even writing the same role value fails: the column is not writable');
select tap.throws($$insert into public.profiles (id) values (gen_random_uuid())$$, '42501',
  'a user cannot insert profile rows');
select tap.throws($$delete from public.profiles$$, '42501', 'a user cannot delete profile rows');
update public.profiles set display_name = 'Ana', locale = 'es';
select tap.ok((select display_name from public.profiles) = 'Ana', 'a user can update display_name on their own row');
-- RLS silently narrows an UPDATE to other rows: 0 rows changed, no error.
update public.profiles set display_name = 'hijack' where id = '22222222-2222-2222-2222-222222222222';
rollback;
select tap.ok((select display_name from public.profiles where id = '22222222-2222-2222-2222-222222222222') is null,
  'a user cannot update another user''s row (RLS filters it, 0 rows)');

-- anon: no grant at all, so a permission error, not an empty result.
begin;
set local role anon;
select tap.throws($$select * from public.profiles$$, '42501', 'anon sees nothing (no grant, permission denied)');
rollback;

-- A signed-in request without a sub claim matches no row.
begin;
set local role authenticated;
set local request.jwt.claims = '{"role":"authenticated"}';
select tap.ok((select count(*) from public.profiles) = 0, 'a token without sub sees no rows (auth.uid() is null)');
rollback;

-- The only way to grant super_admin: SQL run by the lead as the owner (dashboard SQL editor).
update public.profiles set role = 'super_admin' where id = '11111111-1111-1111-1111-111111111111';
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select tap.ok((select role from public.profiles) = 'super_admin', 'a role granted by SQL is read back fresh (no token refresh needed)');
rollback;

-- Deleting the auth user removes the profile.
delete from auth.users where id = '22222222-2222-2222-2222-222222222222';
select tap.ok((select count(*) from public.profiles where id = '22222222-2222-2222-2222-222222222222') = 0,
  'deleting the auth user cascades to the profile');

select 'ALL AUTH RLS TESTS PASSED' as result;
