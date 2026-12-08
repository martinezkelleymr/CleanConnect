-- Minimal local stand-in for the parts of Supabase that the auth example needs.
-- Same approach as knowledge/supabase-integration-expert/examples/supabase-shim.sql, with two differences:
--  * the hosted default privileges are modeled (new public tables are granted to anon and authenticated),
--    so the example proves that its REVOKE and column grants matter;
--  * there is no service_role at all: CleanConnect has no secret key (decision D6).
create role anon nologin noinherit;
create role authenticated nologin noinherit;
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
-- Hosted projects grant every privilege on new public tables to the client roles.
alter default privileges in schema public grant all on tables to anon, authenticated;

-- pgTAP-style helpers (the real repo runs pgTAP with `supabase test db`). SECURITY INVOKER, so
-- they run as whatever role the test has switched to.
create schema tap;
grant usage on schema tap to public;
create function tap.ok(cond boolean, name text) returns void language plpgsql as $$
begin
  if cond is true then raise notice 'ok - %', name;
  else raise exception 'not ok - %', name; end if;
end $$;
-- Passes when the statement fails with the given SQLSTATE.
create function tap.throws(stmt text, expected_state text, name text) returns void language plpgsql as $$
declare raised boolean := false;
begin
  begin
    execute stmt;
  exception when others then
    raised := true;
    if sqlstate <> expected_state then raise exception 'not ok - % (got % %)', name, sqlstate, sqlerrm; end if;
  end;
  if not raised then raise exception 'not ok - % (no error raised)', name; end if;
  raise notice 'ok - %', name;
end $$;
grant execute on all functions in schema tap to public;
