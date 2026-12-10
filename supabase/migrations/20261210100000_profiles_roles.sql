-- Phase 1, migration 1: profiles, the signup trigger, the role guard and the role audit.
-- Source of truth: docs/03-architecture.md section 2 and docs/06-security.md section 3.
-- Same SQL as knowledge/supabase-auth-engineer/examples/01-profiles-auth.sql, plus the guard and audit from 03.
-- Decisions: D6 (no secret key, no service_role), D7. The role is granted only by the lead in the SQL editor.

-- A schema that is NOT in the API's exposed schemas: nothing here can be called over the Data API.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  role         text not null default 'user' check (role in ('user', 'pro', 'host', 'super_admin')),
  display_name text check (char_length(display_name) <= 80),
  locale       text not null default 'en' check (locale in ('en', 'es')),
  created_at   timestamptz not null default now()
);
-- No phone column: it is added by the feature that needs it, with its own review.

alter table public.profiles enable row level security;
-- New public tables start with every privilege granted to the client roles. Take it all back first.
revoke all on table public.profiles from anon, authenticated;
-- Read (RLS narrows it to the caller's own row) and two harmless editable columns.
-- No insert (the trigger creates rows), no delete (cascade from auth.users), never `role`.
grant select on table public.profiles to authenticated;
grant update (display_name, locale) on table public.profiles to authenticated;

create policy "profiles: read own row" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "profiles: update own row" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- The signup trigger. It never reads a role from metadata (users control that field).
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

-- Layer 2 (06 section 3): the role audit and the role guard.
create table private.role_changes (
  id         bigint generated always as identity primary key,
  user_id    uuid not null,                        -- no foreign key: the history outlives a deleted user
  old_role   text,
  new_role   text not null,
  changed_by text not null default session_user,   -- 'postgres' from the SQL editor
  changed_at timestamptz not null default now()
);
alter table private.role_changes enable row level security;   -- no policies: only the owner reads it
revoke all on private.role_changes from public, anon, authenticated;

-- A role change (or an insert with a role other than 'user') is refused while the request carries JWT claims.
-- API requests (PostgREST, Realtime, Storage) always carry claims; the dashboard SQL editor does not.
create function private.guard_role() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('request.jwt.claims', true), '') <> ''
     and ((tg_op = 'INSERT' and new.role <> 'user')
       or (tg_op = 'UPDATE' and new.role is distinct from old.role)) then
    raise exception 'role_change_forbidden' using errcode = '42501';
  end if;
  return new;
end $$;

create function private.log_role_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.role_changes (user_id, old_role, new_role) values (new.id, old.role, new.role);
  return null;
end $$;
revoke all on function private.guard_role(), private.log_role_change() from public, anon, authenticated;

create trigger profiles_guard_role
  before insert or update on public.profiles
  for each row execute function private.guard_role();
create trigger profiles_audit_role
  after update of role on public.profiles
  for each row when (old.role is distinct from new.role) execute function private.log_role_change();
