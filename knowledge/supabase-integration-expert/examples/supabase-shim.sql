-- Minimal local stand-in for the parts of Supabase the RLS example needs:
-- the anon and authenticated roles and auth.uid()/auth.jwt() reading
-- request.jwt.claims, as Supabase's own implementation does.
-- There is deliberately no service_role: CleanConnect has no secret key (decision D6).
-- Test data is seeded as the database owner (the superuser running this script).
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on all functions in schema auth to anon, authenticated;
grant select on auth.users to authenticated;
