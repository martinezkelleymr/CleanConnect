-- Phase 1: keepalive, and the catch-all tests (docs/06 section 13 item 11, docs/05 P13-P15):
-- over pg_proc (search_path, execute grants) and over the table grants (RLS everywhere, anon writes nothing).
begin;
select plan(24);

-- ---------------------------------------------------------------- keepalive
select is((select p.prosecdef from pg_proc p where p.oid = 'public.keepalive()'::regprocedure), false, 'keepalive is security invoker');
select ok(has_function_privilege('anon', 'public.keepalive()', 'execute')
      and not has_function_privilege('authenticated', 'public.keepalive()', 'execute'),
  'only anon may execute keepalive');
set local role anon;
select is(public.keepalive(), 1, 'anon calls keepalive and gets 1');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select throws_ok($$select public.keepalive()$$, '42501', null, 'a signed-in user cannot execute keepalive');
reset role;
select ok((select prosrc from pg_proc where oid = 'public.keepalive()'::regprocedure) !~* '\mfrom\M',
  'keepalive reads no table');

-- ---------------------------------------------------------------- catch-all over pg_proc (public)
-- Every function in public, definer or invoker, pins search_path to the empty string.
select is((select coalesce(array_agg(p.proname::text order by p.proname), '{}')
           from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
             and not (coalesce(p.proconfig, '{}') @> array['search_path=""'])), '{}'::text[],
  'catch-all: every function in public has search_path = ''''');
-- Nothing in public is executable by PUBLIC (a null proacl means the default: execute for PUBLIC).
select is((select coalesce(array_agg(p.proname::text order by p.proname), '{}')
           from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
             and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))),
  '{}'::text[], 'catch-all: no function in public is executable by PUBLIC');
-- Only the named exceptions are executable by anon: keepalive and quote_price (apply_stripe_event joins in phase 5).
select is((select coalesce(array_agg(p.proname::text order by p.proname), '{}')
           from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
             and has_function_privilege('anon', p.oid, 'execute')),
  array['keepalive', 'quote_price'], 'catch-all: anon can execute only keepalive and quote_price');
-- Every security definer function is executable by signed-in users only (apart from named exceptions, none).
select is((select coalesce(array_agg(p.proname::text order by p.proname), '{}')
           from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.prosecdef
             and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
             and (has_function_privilege('anon', p.oid, 'execute') or not has_function_privilege('authenticated', p.oid, 'execute'))),
  '{}'::text[], 'catch-all: every security definer function is executable by authenticated and not by anon');
select is((select coalesce(array_agg(p.proname::text order by p.proname), '{}') from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.prosecdef),
  array['accept_job', 'assign_pro', 'cancel_booking', 'complete_job', 'create_booking', 'get_job_access',
        'list_available_pros', 'my_jobs', 'my_pro_status', 'payments_enabled', 'release_job', 'start_job', 'unassign_pro'],
  'the 13 security definer functions are exactly the listed ones (D11 payments_enabled + ADR 0003 RPCs + unassign_pro)');
-- pro_block_reason is the one eligibility rule: security invoker, and no client role can run it.
select ok(not has_function_privilege('anon', 'public.pro_block_reason(uuid, uuid, text, timestamptz, uuid, boolean)', 'execute')
      and not has_function_privilege('authenticated', 'public.pro_block_reason(uuid, uuid, text, timestamptz, uuid, boolean)', 'execute')
      and not (select p.prosecdef from pg_proc p where p.oid = 'public.pro_block_reason(uuid, uuid, text, timestamptz, uuid, boolean)'::regprocedure),
  'pro_block_reason is security invoker and executable by neither anon nor authenticated');
-- R2: no function body in public can grant a role or create a pros row.
select is((select coalesce(array_agg(p.proname::text order by p.proname), '{}') from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and (p.prosrc ~* 'update\s+public\.profiles' or p.prosrc ~* 'insert\s+into\s+public\.pros\M')), '{}'::text[],
  'R2: no public function updates profiles or inserts into pros');
-- Trigger-only functions live in private, and nobody but the owner can run them.
select is((select coalesce(array_agg(p.proname::text order by p.proname), '{}')
           from pg_proc p where p.pronamespace = 'private'::regnamespace
             and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
               or not (coalesce(p.proconfig, '{}') @> array['search_path=""']))),
  '{}'::text[], 'catch-all: private functions pin search_path and no client role can execute them');
select ok(not has_schema_privilege('anon', 'private', 'usage') and not has_schema_privilege('authenticated', 'private', 'usage'),
  'client roles have no usage on the private schema');

-- ---------------------------------------------------------------- catch-all over the tables
select is((select coalesce(array_agg(n.nspname || '.' || c.relname order by c.relname), '{}')
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where c.relkind in ('r', 'p') and n.nspname in ('public', 'private') and not c.relrowsecurity),
  '{}'::text[], 'catch-all: RLS is enabled on every table in public and private');
select is((select coalesce(array_agg(t.table_name::text order by t.table_name), '{}')
           from information_schema.role_table_grants t
           where t.table_schema = 'public' and t.grantee = 'anon'
             and t.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
  '{}'::text[], 'catch-all: anon holds no insert, update, delete, truncate, references or trigger grant on any public table');
select is((select coalesce(array_agg(c.relname::text order by c.relname), '{}')
           from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
             and (has_any_column_privilege('anon', c.oid, 'insert') or has_any_column_privilege('anon', c.oid, 'update'))),
  '{}'::text[], 'catch-all: anon has no column-level insert or update either');
select is((select coalesce(array_agg(t.table_name::text order by t.table_name), '{}')
           from information_schema.role_table_grants t
           where t.table_schema = 'public' and t.grantee = 'authenticated'
             and t.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')),
  '{}'::text[], 'catch-all: authenticated holds no truncate, references or trigger grant');
select is((select coalesce(array_agg(t.table_name::text order by t.table_name), '{}')
           from information_schema.role_table_grants t
           where t.table_schema = 'public' and t.grantee = 'authenticated' and t.privilege_type in ('INSERT', 'DELETE')
           group by t.table_schema),
  array['pro_applications', 'pro_availability', 'pro_services', 'properties', 'properties'],
  'catch-all: authenticated may insert and delete only on properties and the pro tables (pro_services, pro_availability, pro_applications), all own-row policies');
select is((select coalesce(array_agg(c.relname::text order by c.relname), '{}')
           from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
             and c.relname not in ('properties', 'profiles', 'pros', 'pro_services', 'pro_availability', 'pro_applications')
             and (has_any_column_privilege('authenticated', c.oid, 'update') or has_any_column_privilege('authenticated', c.oid, 'insert'))),
  '{}'::text[], 'catch-all: authenticated can write no table other than properties, profiles, pros and the three pro tables');
select is((select array_agg(c.relname::text order by c.relname)
           from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'),
  array['bookings', 'pro_applications', 'pro_availability', 'pro_services', 'profiles', 'properties', 'pros', 'reviews',
        'service_areas', 'service_prices'],
  'the public schema holds exactly the ten tables (six phase 1 tables, service_areas and the three pro tables)');
select is((select array_agg(c.relname::text order by c.relname)
           from pg_class c where c.relnamespace = 'private'::regnamespace and c.relkind = 'r'),
  array['booking_events', 'feature_flag_changes', 'feature_flags', 'pro_name_changes', 'rate_counters', 'role_changes'],
  'the private schema holds exactly the audit tables and the payments flag tables');
select is((select count(*) from pg_policy where polrelid = 'public.bookings'::regclass), 1::bigint,
  'bookings has exactly one policy (select); no write policy exists');
select is((select count(*) from information_schema.columns c
           where c.table_schema = 'public' and c.table_name = 'profiles'
             and has_column_privilege('authenticated', 'public.profiles', c.column_name, 'update')), 2::bigint,
  'authenticated can update exactly two profiles columns (display_name, locale), never role');

select * from finish();
rollback;
