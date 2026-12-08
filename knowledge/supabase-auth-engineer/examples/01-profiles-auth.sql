-- Example 1: profiles with a role, a signup trigger, select-own RLS and NO update on role.
-- Sources: https://supabase.com/docs/guides/auth/managing-user-data
--          https://supabase.com/docs/guides/database/postgres/row-level-security
-- Decisions: D6 (no secret key; the role is changed only by the lead in the dashboard SQL editor) and D7.

-- A schema that is NOT in the API's "Exposed schemas": a security definer function here
-- cannot be called over the Data API.
create schema private;
revoke all on schema private from public;

create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  role         text not null default 'user' check (role in ('user', 'pro', 'host', 'super_admin')),
  display_name text check (char_length(display_name) <= 80),
  locale       text not null default 'en' check (locale in ('en', 'es')),
  created_at   timestamptz not null default now()
);

alter table public.profiles enable row level security;
-- New public tables start with every privilege granted to the client roles. Take it all back first.
revoke all on table public.profiles from anon, authenticated;
-- Signed-in users may read rows (RLS narrows it to their own) and edit two harmless columns.
-- There is no grant on `role` for update, no insert and no delete: a client can never change a role.
grant select on table public.profiles to authenticated;
grant update (display_name, locale) on table public.profiles to authenticated;

create policy "profiles: read own row" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "profiles: update own row" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- The signup trigger. It never reads a role from user_metadata (users control that field).
-- If it fails, every sign-up fails, so keep it tiny and tested.
create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name, locale)
  values (
    new.id,
    nullif(left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 80), ''),
    case when new.raw_user_meta_data ->> 'locale' = 'es' then 'es' else 'en' end
  );
  return new;
end $$;
revoke all on function private.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();
