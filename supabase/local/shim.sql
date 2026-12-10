-- Local stand-in for the parts of Supabase the migrations and tests need. Loaded by tests/run-local.sh BEFORE the
-- migrations. Never part of `supabase db reset` (it lives outside supabase/migrations and supabase/tests).
-- Based on knowledge/supabase-auth-engineer/examples/supabase-shim.sql. There is no service_role: D6.
create role anon nologin noinherit;
create role authenticated nologin noinherit;

create schema extensions;
grant usage on schema extensions to anon, authenticated;
create extension pgtap with schema extensions;

create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  raw_user_meta_data jsonb not null default '{}',
  raw_app_meta_data jsonb not null default '{}'
);
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on all functions in schema auth to anon, authenticated;

-- Hosted projects grant every privilege on new public tables AND execute on new public functions to the client
-- roles. Model both, so the migrations' revokes are proven necessary.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
