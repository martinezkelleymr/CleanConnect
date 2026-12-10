-- Phase 1, migration 5: the provider model (ADR 0003, option (c) hybrid: the customer picks a free pro, the lead
-- assigns the rest). Accepted 2026-12-10 (D12). Depends on 20261210100300 (D11 flag).
-- Source of truth: docs/adr/0003-provider-model.md sections 4 and 5, Argus's requirements R1 to R12, T5 to T7, U1 to U8.
-- Additive. Everything for this one decision is in this file so it stays reversible. The only non-additive pieces are
-- one column-grant revoke (hourly_floor_cents leaves the public select list) and `create or replace` of three
-- functions (handle_new_user, accept_job, start_job keep their signatures). It also adds one column and one index to
-- private.booking_events (db_user, booking_id), a counter table for the rate limit and a name-change audit table.
-- Decisions D6 (no secret key, no service_role) and D7 (roles only by the lead's SQL) hold: nothing here grants a role,
-- approves an application or inserts a pros row. No pro can assign themself to a job (finding T6).

-- ------------------------------------------------------------------------- the [A] constants (ONE place)
-- Marco confirmed these (docs/specs/marketplace-providers.md section 11). To change a number, add a migration that does
-- `create or replace` of this function. Nothing else repeats a value, with two exceptions that cannot read `private`:
--   * the language list is also written in the CHECK constraints of pros and pro_applications (a CHECK runs as the
--     caller, who has no access to `private`); a pgTAP assertion proves the three copies are identical;
--   * the lead's runbook SQL (ADR 6.2) holds the 12 h stuck mark and the 90-day retention; it should select them from
--     here: `select stuck_request_hours, application_retention_days from private.provider_rules();`
create function private.provider_rules()
returns table (job_minutes int, notes_before_minutes int, notes_after_minutes int, access_ends_hours int,
               start_before_minutes int, start_after_minutes int, reapply_days int,
               application_retention_days int, stuck_request_hours int, languages text[],
               rate_per_hour int, rate_per_day int, max_assignments int, reserved_names text[])
language sql immutable set search_path = '' as $$
  select 180,    -- planned job length in minutes (hours check and overlap check)
         120,    -- access notes open this many minutes BEFORE the job starts
         720,    -- access notes stay open this many minutes AFTER the job starts (12 h)
         24,     -- the address is readable until this many hours after the start; later: not_found
         120,    -- start_job opens this many minutes before the start
         240,    -- start_job closes this many minutes after the start
         30,     -- days a rejected applicant waits before applying again
         90,     -- days the lead keeps REJECTED applications before deleting them (runbook, not enforced here)
         12,     -- hours a pending assignment may wait before the lead's query flags it (runbook only)
         array['en', 'es', 'ht', 'pt', 'fr']::text[],
         60,     -- list_available_pros + assign_pro calls per user per hour (shared budget, W4-1)
         300,    -- the same, per UTC day
         5,      -- assign_pro / reassign_pro by the customer, per booking (W4-4); the lead's own assignments do not count
         -- pros.public_name may not be one of these (whole word, or the whole name with spaces and punctuation removed);
         -- words of 9+ letters also match anywhere inside the name ("Clean-Connect Team"). Lower case, letters and digits only.
         array['cleanconnect', 'support', 'admin', 'staff', 'official', 'moderator', 'verified']::text[]
$$;
revoke all on function private.provider_rules() from public, anon, authenticated;

-- ------------------------------------------------------------------------- 4.1 service_areas (reference data)
create table public.service_areas (
  zip        text primary key check (zip ~ '^[0-9]{5}$'),
  county     text not null check (county in ('miami_dade', 'broward', 'palm_beach')),
  city       text not null check (char_length(city) between 1 and 60),
  created_at timestamptz not null default now()
);
alter table public.service_areas enable row level security;
revoke all on public.service_areas from anon, authenticated;
grant select on public.service_areas to anon, authenticated;
create policy "service_areas: everyone reads" on public.service_areas
  for select to anon, authenticated using (true);

-- SEED: only the 8 ZIP codes the test fixtures use. The full Census 2020 ZCTA list (Miami-Dade, Broward, Palm Beach)
-- is loaded by the follow-up migration 20261210100500_service_areas_seed.sql, which records the file, URL, download date
-- and the rules. All 8 rows below agree with the Census file (county and city), so that migration leaves them unchanged.
insert into public.service_areas (zip, county, city) values
  ('33101', 'miami_dade', 'Miami'),
  ('33131', 'miami_dade', 'Miami'),
  ('33139', 'miami_dade', 'Miami Beach'),
  ('33140', 'miami_dade', 'Miami Beach'),
  ('33301', 'broward',    'Fort Lauderdale'),
  ('33304', 'broward',    'Fort Lauderdale'),
  ('33401', 'palm_beach', 'West Palm Beach'),
  ('33432', 'palm_beach', 'Boca Raton');

-- ------------------------------------------------------------------------- 4.2 pros (changed)
alter table public.pros
  add column public_name      text check (char_length(public_name) between 1 and 40),
  add column languages        text[] not null default '{}'
    check (cardinality(languages) <= 5 and languages <@ array['en', 'es', 'ht', 'pt', 'fr']),
  add column years_experience smallint check (years_experience between 0 and 60),
  add column reviews_count    int not null default 0 check (reviews_count >= 0),
  add column jobs_completed   int not null default 0 check (jobs_completed >= 0),
  add column accepting_jobs   boolean not null default true,
  add constraint pros_active_needs_passed_check check (not active or background_check_status = 'passed');   -- R3

-- hourly_floor_cents stays in the table, unused and unreadable by clients (a later two-step drop).
revoke select on public.pros from anon, authenticated;
grant select (id, public_name, bio, service_zips, rating, reviews_count, jobs_completed,
              languages, years_experience, active) on public.pros to anon, authenticated;
revoke update on public.pros from anon, authenticated;
grant update (public_name, bio, service_zips, languages, years_experience, accepting_jobs) on public.pros to authenticated;

create policy "pros: a customer reads the pro on their own booking" on public.pros
  for select to authenticated using (exists (
    select 1 from public.bookings b where b.pro_id = pros.id and b.customer_id = (select auth.uid())));

-- Every service zip must exist in service_areas. Trigger-only, so it lives in private (D6 allows that).
-- security invoker (W4-9): the caller already reads service_areas (public select policy), so no extra privilege is needed.
create function private.check_pro_zips() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if exists (select 1 from unnest(new.service_zips) z where not exists (select 1 from public.service_areas a where a.zip = z)) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'service_zips';
  end if;
  return new;
end $$;
revoke all on function private.check_pro_zips() from public, anon, authenticated;
create trigger pros_check_zips before insert or update of service_zips on public.pros
  for each row execute function private.check_pro_zips();

-- W4-8: reserved words in public_name, and an audit of every name change. The name is what customers choose by, so a pro
-- must not pose as the platform. Stays security definer: it reads private.provider_rules() and writes the audit table.
-- Limits, stated plainly: ASCII letters and digits only are compared (a look-alike letter from another alphabet, or
-- leet-speak, gets through); the audit table is the backstop and the lead reviews it.
create table private.pro_name_changes (
  id         bigint generated always as identity primary key,
  pro_id     uuid not null,                       -- no foreign key: the history outlives the pro
  old_name   text,
  new_name   text,
  actor      uuid,                                -- auth.uid(); null = the lead's SQL
  db_user    text not null default session_user,
  created_at timestamptz not null default now()
);
create index pro_name_changes_pro_idx on private.pro_name_changes (pro_id);
alter table private.pro_name_changes enable row level security;     -- no policies: only the owner reads it
revoke all on private.pro_name_changes from public, anon, authenticated;

create function private.check_pro_name() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_norm text; v_tokens text[];
begin
  if new.public_name is not distinct from (case when tg_op = 'UPDATE' then old.public_name end) then return new; end if;
  if new.public_name is not null then
    v_norm := regexp_replace(lower(new.public_name), '[^a-z0-9]', '', 'g');
    v_tokens := regexp_split_to_array(lower(new.public_name), '[^a-z0-9]+');
    if exists (select 1 from unnest((select r.reserved_names from private.provider_rules() r)) w
                where v_norm = w or w = any (v_tokens) or (char_length(w) >= 9 and position(w in v_norm) > 0)) then
      raise exception 'invalid_input' using errcode = '22023', detail = 'reserved_name';
    end if;
  end if;
  insert into private.pro_name_changes (pro_id, old_name, new_name, actor)
  values (new.id, case when tg_op = 'UPDATE' then old.public_name end, new.public_name, auth.uid());
  return new;
end $$;
revoke all on function private.check_pro_name() from public, anon, authenticated;
create trigger pros_check_name before insert or update of public_name on public.pros
  for each row execute function private.check_pro_name();

-- ------------------------------------------------------------------------- 4.3 pro_services
create table public.pro_services (
  pro_id     uuid not null default auth.uid() references public.pros (id) on delete cascade,
  service    text not null references public.service_prices (code),
  created_at timestamptz not null default now(),
  primary key (pro_id, service)
);
create index pro_services_service_idx on public.pro_services (service);
alter table public.pro_services enable row level security;
revoke all on public.pro_services from anon, authenticated;
grant select (pro_id, service) on public.pro_services to anon, authenticated;
grant insert (service), delete on public.pro_services to authenticated;
create policy "pro_services: public reads active pros" on public.pro_services
  for select to anon, authenticated
  using (exists (select 1 from public.pros p where p.id = pro_id and p.active));
create policy "pro_services: a pro reads own" on public.pro_services
  for select to authenticated using (pro_id = (select auth.uid()));
create policy "pro_services: a pro adds own" on public.pro_services
  for insert to authenticated
  with check (pro_id = (select auth.uid())
    and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.role = 'pro')
    and exists (select 1 from public.service_prices s where s.code = service and s.kind = 'service' and s.active));
create policy "pro_services: a pro removes own" on public.pro_services
  for delete to authenticated using (pro_id = (select auth.uid()));

-- ------------------------------------------------------------------------- 4.4 pro_availability (private, T7)
create table public.pro_availability (
  id         uuid primary key default gen_random_uuid(),
  pro_id     uuid not null default auth.uid() references public.pros (id) on delete cascade,
  weekday    smallint not null check (weekday between 1 and 7),          -- ISO, 1 = Monday, America/New_York
  start_min  smallint not null check (start_min between 0 and 1439),     -- local wall-clock minutes
  end_min    smallint not null check (end_min between 1 and 1440),
  created_at timestamptz not null default now(),
  check (end_min > start_min)
);
create index pro_availability_pro_weekday_idx on public.pro_availability (pro_id, weekday);
alter table public.pro_availability enable row level security;
revoke all on public.pro_availability from anon, authenticated;           -- anon: nothing, ever
grant select, delete on public.pro_availability to authenticated;
grant insert (weekday, start_min, end_min), update (weekday, start_min, end_min) on public.pro_availability to authenticated;
create policy "pro_availability: a pro reads own" on public.pro_availability
  for select to authenticated using (pro_id = (select auth.uid()));
create policy "pro_availability: a pro adds own" on public.pro_availability
  for insert to authenticated
  with check (pro_id = (select auth.uid())
    and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.role = 'pro'));
create policy "pro_availability: a pro edits own" on public.pro_availability
  for update to authenticated
  using (pro_id = (select auth.uid())) with check (pro_id = (select auth.uid()));
create policy "pro_availability: a pro removes own" on public.pro_availability
  for delete to authenticated using (pro_id = (select auth.uid()));

-- At most 21 windows per pro, and no overlap on the same weekday. The pros row lock serialises one pro's writes.
-- (No btree_gist extension needed.)
-- security invoker (W4-9): the writer is always the pro themself (select, update and insert policies are all
-- pro_id = auth.uid(), and the pros update policy lets them lock their own row) or the lead as table owner.
create function private.check_pro_availability() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.pros p where p.id = new.pro_id for update;
  if tg_op = 'INSERT' and (select count(*) from public.pro_availability a where a.pro_id = new.pro_id) >= 21 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'availability_limit';
  end if;
  if exists (select 1 from public.pro_availability a
              where a.pro_id = new.pro_id and a.weekday = new.weekday and a.id is distinct from new.id
                and a.start_min < new.end_min and new.start_min < a.end_min) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'availability_overlap';
  end if;
  return new;
end $$;
revoke all on function private.check_pro_availability() from public, anon, authenticated;
create trigger pro_availability_check before insert or update on public.pro_availability
  for each row execute function private.check_pro_availability();

-- ------------------------------------------------------------------------- 4.5 pro_applications (R1, R4)
create table public.pro_applications (
  id                 uuid primary key default gen_random_uuid(),
  applicant_id       uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  legal_name         text not null check (char_length(legal_name) between 2 and 120),
  phone              text not null check (phone ~ '^\+1[2-9][0-9]{9}$'),                  -- E.164, US
  service_zips       text[] not null check (cardinality(service_zips) between 1 and 50),
  services           text[] not null check (cardinality(services) between 1 and 10),
  languages          text[] not null default '{}'
    check (cardinality(languages) <= 5 and languages <@ array['en', 'es', 'ht', 'pt', 'fr']),
  years_experience   smallint check (years_experience between 0 and 60),
  bio                text check (char_length(bio) <= 500),
  has_own_supplies   boolean not null,
  consents_to_check  boolean not null check (consents_to_check),
  contractor_ack     boolean not null check (contractor_ack),
  status             text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected')),
  reviewed_at        timestamptz,
  created_at         timestamptz not null default now()
);
create unique index pro_applications_one_open on public.pro_applications (applicant_id) where status in ('submitted', 'approved');
alter table public.pro_applications enable row level security;
revoke all on public.pro_applications from anon, authenticated;
grant select on public.pro_applications to authenticated;
grant insert (legal_name, phone, service_zips, services, languages, years_experience, bio,
              has_own_supplies, consents_to_check, contractor_ack) on public.pro_applications to authenticated;
grant delete on public.pro_applications to authenticated;
create policy "pro_applications: read own" on public.pro_applications
  for select to authenticated using (applicant_id = (select auth.uid()));
create policy "pro_applications: a user applies" on public.pro_applications
  for insert to authenticated
  with check (applicant_id = (select auth.uid())
    and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.role = 'user'));
create policy "pro_applications: withdraw own submitted" on public.pro_applications
  for delete to authenticated using (applicant_id = (select auth.uid()) and status = 'submitted');

-- DEVIATION FROM THE ADR TEXT: the re-apply wait is a trigger, not a policy clause, so its number comes from
-- private.provider_rules() (a policy runs as the caller, who cannot read `private`). Same effect: refused. The SQLSTATE is
-- P0001 (the ADR said 42501), so every business refusal is matched by its word. This trigger stays security definer: it
-- must read private.provider_rules().
create function private.check_pro_application() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.pro_applications a
              where a.applicant_id = new.applicant_id and a.status = 'rejected'
                and a.reviewed_at > now() - make_interval(days => (select r.reapply_days from private.provider_rules() r))) then
    raise exception 'reapply_too_soon' using errcode = 'P0001';       -- P0001 like every other business word: clients match the word
  end if;
  return new;
end $$;
revoke all on function private.check_pro_application() from public, anon, authenticated;
create trigger pro_applications_check before insert on public.pro_applications
  for each row execute function private.check_pro_application();

-- ------------------------------------------------------------------------- 4.7 handle_new_user (B10)
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name, locale)
  values (
    new.id,
    nullif(left(coalesce(new.raw_user_meta_data ->> 'display_name', new.raw_user_meta_data ->> 'full_name',
                         new.raw_user_meta_data ->> 'name', ''), 80), ''),
    case when new.raw_user_meta_data ->> 'locale' = 'es' then 'es' else 'en' end
  );
  return new;
end $$;
revoke all on function private.handle_new_user() from public, anon, authenticated;

-- ------------------------------------------------------------------------- audit table additions (W4-3, F10)
-- Who really wrote the row: session_user is the login role (postgres in the SQL editor, authenticator for the API) and does
-- not change with SET ROLE. Rows written before this migration get the role that ran it.
alter table private.booking_events add column db_user text not null default session_user;
create index booking_events_booking_idx on private.booking_events (booking_id);

-- ------------------------------------------------------------------------- rate limit (W4-1)
-- Fixed windows per user: an hour and a UTC day, one shared budget for list_available_pros and assign_pro.
-- Postgres has no autonomous transaction, so a call that RAISES rolls its own increment back. Design: assign_pro
-- increments first, then runs its checks inside a BEGIN ... EXCEPTION sub-block and RETURNS the refusal word instead of
-- raising, so the transaction commits and the increment stays: failed probes cost budget (W4-1). Only 'rate_limited' and
-- 'not_authenticated' still raise (a raised rate_limited rolls back, so the counter just stays at the limit).
-- list_available_pros keeps raising (it returns a table, so it cannot return a word): its refusals (invalid_input,
-- not_found) concern the caller's own property or the request shape, expose no roster data, and stay free.
create table private.rate_counters (
  user_id      uuid not null references public.profiles (id) on delete cascade,
  scope        text not null check (scope in ('hour', 'day')),
  window_start timestamptz not null,
  calls        int not null default 0,
  primary key (user_id, scope, window_start)
);
alter table private.rate_counters enable row level security;        -- no policies: only the owner reads it
revoke all on private.rate_counters from public, anon, authenticated;

-- Called only from the definer RPCs below (so it runs as the owner); no client role can execute it. It also deletes the
-- caller's own counters older than two days, so the table stays at about six rows per active user.
create function private.rate_limit_hit(p_uid uuid) returns void
language plpgsql set search_path = '' as $$
declare v_rules record; v_hour timestamptz; v_day timestamptz; v_h int; v_d int;
begin
  select * into v_rules from private.provider_rules();
  v_hour := to_timestamp(floor(extract(epoch from now()) / 3600) * 3600);
  v_day  := to_timestamp(floor(extract(epoch from now()) / 86400) * 86400);
  delete from private.rate_counters c where c.user_id = p_uid and c.window_start < now() - interval '2 days';
  insert into private.rate_counters as c (user_id, scope, window_start, calls) values (p_uid, 'hour', v_hour, 1)
    on conflict (user_id, scope, window_start) do update set calls = c.calls + 1 returning c.calls into v_h;
  insert into private.rate_counters as c (user_id, scope, window_start, calls) values (p_uid, 'day', v_day, 1)
    on conflict (user_id, scope, window_start) do update set calls = c.calls + 1 returning c.calls into v_d;
  if v_h > v_rules.rate_per_hour or v_d > v_rules.rate_per_day then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
end $$;
revoke all on function private.rate_limit_hit(uuid) from public, anon, authenticated;

-- Scheduled prune (W4-10). Called by pg_cron once a day (registered below), never by a client: no execute for any client
-- role, and keepalive() is untouched, so anon's execute list does not change. Retention: rate counters 2 days (the longest
-- window is a UTC day), name-change audit rows 365 days. Returns the number of rows deleted. Security invoker: it runs as
-- the owner (pg_cron job, or the lead's SQL), which owns both tables.
create function private.prune_counters() returns int
language plpgsql security invoker set search_path = '' as $$
declare v_a int; v_b int;
begin
  delete from private.rate_counters where window_start < now() - interval '2 days';
  get diagnostics v_a = row_count;
  delete from private.pro_name_changes where created_at < now() - interval '365 days';
  get diagnostics v_b = row_count;
  return v_a + v_b;
end $$;
revoke all on function private.prune_counters() from public, anon, authenticated;

-- Schedule it where pg_cron exists (Supabase Free has it). Skipped, with a notice, where it does not (a plain local
-- Postgres); then the lead runs `select private.prune_counters();` now and then. Never fails the migration.
do $cron$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('cleanconnect-prune-counters', '17 4 * * *', 'select private.prune_counters()');
  else
    raise notice 'pg_cron is not available: private.prune_counters() is not scheduled';
  end if;
exception when others then
  raise notice 'prune schedule not created: %', sqlerrm;
end $cron$;

-- ------------------------------------------------------------------------- pro_block_reason (the one eligibility rule)
-- security invoker, NO execute for any client role: only definer RPCs (running as the owner), the trigger and the
-- lead's SQL call it. Returns null when the pro may take the job, else the first failing reason word.
-- It reads private.feature_flags directly (missing row = on); public.payments_enabled() would raise for the lead.
create function public.pro_block_reason(p_pro_id uuid, p_property_id uuid, p_service text, p_scheduled_at timestamptz,
                                        p_booking_id uuid, p_check_schedule boolean)
returns text
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_rules record;
  v_pro   public.pros;
  v_prop  public.properties;
  v_local timestamp := p_scheduled_at at time zone 'America/New_York';        -- wall clock, DST-safe
  v_dow   int := extract(isodow from v_local)::int;
  v_min   int := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;
  v_len   int;
begin
  select * into v_rules from private.provider_rules();
  v_len := v_rules.job_minutes;
  if (select p.role from public.profiles p where p.id = p_pro_id) is distinct from 'pro' then return 'not_pro'; end if;
  select * into v_pro from public.pros p where p.id = p_pro_id;
  if not found or not v_pro.active or v_pro.background_check_status <> 'passed' then return 'inactive'; end if;   -- B8
  if coalesce((select f.enabled from private.feature_flags f where f.name = 'payments_enabled'), true)
     and v_pro.payout_status <> 'enabled' then return 'payout'; end if;                                          -- D11
  select * into v_prop from public.properties pr where pr.id = p_property_id;
  if not found then return 'property'; end if;
  if p_pro_id = v_prop.owner_id
     or exists (select 1 from public.bookings b where b.id = p_booking_id and b.customer_id = p_pro_id) then
    return 'own_property';
  end if;
  if not exists (select 1 from public.pro_services s where s.pro_id = p_pro_id and s.service = p_service) then return 'service'; end if;
  if v_prop.zip is null or not (v_prop.zip = any (v_pro.service_zips)) then return 'zip'; end if;
  if not p_check_schedule then return null; end if;                                                              -- trust rules end here
  -- F12: a pro with no public_name is never listed or assigned by a customer (the customer picks by name). Decided here,
  -- in the schedule part only, so the lead can still assign such a pro and a nameless pro can still accept (trust rules).
  if v_pro.public_name is null then return 'inactive'; end if;
  if not v_pro.accepting_jobs then return 'paused'; end if;
  if not exists (select 1 from public.pro_availability a where a.pro_id = p_pro_id and a.weekday = v_dow
                  and a.start_min <= v_min and v_min + v_len <= a.end_min) then return 'hours'; end if;
  if exists (select 1 from public.bookings b where b.pro_id = p_pro_id and b.id is distinct from p_booking_id
              and b.status in ('requested', 'accepted', 'in_progress')
              and tstzrange(b.scheduled_at, b.scheduled_at + make_interval(mins => v_len))
               && tstzrange(p_scheduled_at, p_scheduled_at + make_interval(mins => v_len))) then return 'overlap'; end if;
  return null;
end $$;
revoke all on function public.pro_block_reason(uuid, uuid, text, timestamptz, uuid, boolean) from public, anon, authenticated;

-- B8 helper (private, called only from definer RPCs): the caller has role 'pro' AND an active, background-checked pros row.
create function private.assert_active_pro(p_uid uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if (select p.role from public.profiles p where p.id = p_uid) is distinct from 'pro' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.pros x where x.id = p_uid and x.active and x.background_check_status = 'passed') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end $$;
revoke all on function private.assert_active_pro(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------------- 4.6 bookings (changed) and its trigger
alter table public.bookings add column pro_assigned_at timestamptz;     -- set only by the trigger below
-- Set by release_job (a pro declined or released), cleared when a pro is assigned again. Lets the customer tell "a pro
-- declined" from "any available pro" after a refresh, without saying which pro. The customer already reads it through
-- the existing select grant and "parties read" policy; no client write grant exists.
alter table public.bookings add column pro_declined_at timestamptz;
create index bookings_pro_open_idx on public.bookings (pro_id, scheduled_at)
  where pro_id is not null and status in ('requested', 'accepted', 'in_progress');

-- Runs for every writer: the definer RPCs and the lead's SQL alike. Only on UPDATE (no path inserts a booking with a pro).
create function private.check_booking_pro() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.pro_id is not distinct from old.pro_id then return new; end if;
  if new.pro_id is null then
    -- Unassign.
    if old.status not in ('requested', 'accepted') or new.status <> 'requested' then
      raise exception 'invalid_transition' using errcode = '55000';
    end if;
    new.pro_assigned_at := null;
  else
    -- Assign or replace: trust rules only (the lead may override hours, overlap and pause after talking to the pro).
    if old.status <> 'requested' or new.status <> 'requested' then
      raise exception 'invalid_transition' using errcode = '55000';
    end if;
    if public.pro_block_reason(new.pro_id, new.property_id, new.service, new.scheduled_at, new.id, false) is not null then
      raise exception 'pro_unavailable' using errcode = 'P0001';
    end if;
    new.pro_assigned_at := now();
    new.pro_declined_at := null;
  end if;
  -- W4-3: every pro change is audited here, whoever makes it, UNLESS the calling RPC says it writes its own richer audit
  -- row (assign_pro, release_job set the transaction-local flag just before their update; it is one-shot, so the next
  -- change in the same transaction is audited again). The lead's SQL carries no JWT claims: actor null, 'lead_*'.
  -- db_user (session_user) records the real login role. The flag only skips a duplicate row; a client cannot change
  -- pro_id at all (no column grant), so it is not a way around anything.
  if coalesce(current_setting('cleanconnect.rpc_audited', true), '') = 'on' then
    perform set_config('cleanconnect.rpc_audited', 'off', true);
  else
    insert into private.booking_events (booking_id, actor, action, from_status, to_status)
    values (new.id, auth.uid(),
            case when auth.uid() is null then 'lead_' else 'direct_' end
            || case when new.pro_id is null then 'unassign_pro' when old.pro_id is null then 'assign_pro' else 'reassign_pro' end,
            old.status, new.status);                                       -- F9: the real before and after
  end if;
  return new;
end $$;
revoke all on function private.check_booking_pro() from public, anon, authenticated;
create trigger bookings_check_pro before update of pro_id on public.bookings
  for each row execute function private.check_booking_pro();

-- ------------------------------------------------------------------------- RPCs (all: definer, search_path '', authenticated only)
-- list_available_pros: up to 20 free, eligible pros for the caller's own property, service and 15-minute start.
create function public.list_available_pros(p_property_id uuid, p_service text, p_scheduled_at timestamptz)
returns table (pro_id uuid, public_name text, rating numeric, reviews_count int, jobs_completed int,
               languages text[], years_experience smallint)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.rate_limit_hit(v_uid);                                                  -- W4-1: 'rate_limited'
  if p_property_id is null or p_service is null or p_scheduled_at is null
     or p_scheduled_at <= now() or p_scheduled_at > now() + interval '1 year'
     or extract(minute from p_scheduled_at at time zone 'UTC')::int % 15 <> 0
     or extract(second from p_scheduled_at at time zone 'UTC') <> 0 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  perform 1 from public.properties pr where pr.id = p_property_id and pr.owner_id = v_uid;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform 1 from public.service_prices s where s.code = p_service and s.kind = 'service' and s.active;
  if not found then raise exception 'invalid_input' using errcode = '22023', detail = 'service'; end if;
  return query
    select p.id, p.public_name, p.rating, p.reviews_count, p.jobs_completed, p.languages, p.years_experience
      from public.pros p
     where public.pro_block_reason(p.id, p_property_id, p_service, p_scheduled_at, null, true) is null
     order by (p.reviews_count >= 3) desc, p.rating desc, p.jobs_completed desc, p.public_name
     limit 20;
end $$;
revoke all on function public.list_available_pros(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.list_available_pros(uuid, text, timestamptz) to authenticated;

-- assign_pro: only the booking's customer assigns (R5). No pro can assign themself.
-- CONTRACT (changed in this migration, W4-1): it returns text. 'assigned' on success; a business refusal is RETURNED as its
-- word ('pro_unavailable', 'invalid_input', 'not_found', 'invalid_transition', 'assignment_limit'), not raised, so the rate
-- counter increment commits (see the note above the counter table). It still RAISES 'not_authenticated' (28000),
-- 'rate_limited' (P0001) and 42501 for a role without execute. Nothing is written when a word is returned.
create function public.assign_pro(p_booking_id uuid, p_pro_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); b public.bookings; v_rules record;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.rate_limit_hit(v_uid);               -- W4-1: 'rate_limited'. OUTSIDE the sub-block: this write must survive a refusal.
  begin
    select * into v_rules from private.provider_rules();
    if p_booking_id is null or p_pro_id is null then raise exception 'invalid_input' using errcode = '22023'; end if;
    select * into b from public.bookings x where x.id = p_booking_id and x.customer_id = v_uid for update;
    if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
    if b.status <> 'requested' or b.scheduled_at <= now() then
      raise exception 'invalid_transition' using errcode = '55000';
    end if;
    if b.pro_id is not distinct from p_pro_id then return 'assigned'; end if;              -- idempotent
    if exists (select 1 from private.booking_events e
                where e.booking_id = p_booking_id and e.actor = p_pro_id
                  and e.action in ('decline_job', 'release_job', 'release_job_late')) then
      raise exception 'pro_unavailable' using errcode = 'P0001';
    end if;
    -- W4-4: at most max_assignments customer assignments per booking (the booking row is locked, so this cannot race).
    if (select count(*) from private.booking_events e
         where e.booking_id = p_booking_id and e.action in ('assign_pro', 'reassign_pro')) >= v_rules.max_assignments then
      raise exception 'assignment_limit' using errcode = 'P0001';
    end if;
    perform 1 from public.pros p where p.id = p_pro_id for update;                         -- lock order: booking, then pro
    if public.pro_block_reason(p_pro_id, b.property_id, b.service, b.scheduled_at, p_booking_id, true) is not null then
      raise exception 'pro_unavailable' using errcode = 'P0001';                          -- one word for every reason
    end if;
    perform set_config('cleanconnect.rpc_audited', 'on', true);                            -- this RPC writes the audit row
    update public.bookings set pro_id = p_pro_id where id = p_booking_id;                  -- the trigger re-checks trust rules
    perform set_config('cleanconnect.rpc_audited', 'off', true);
    insert into private.booking_events (booking_id, actor, action, from_status, to_status)
    values (p_booking_id, v_uid, case when b.pro_id is null then 'assign_pro' else 'reassign_pro' end, 'requested', 'requested');
    return 'assigned';
  exception when sqlstate 'P0001' or sqlstate '22023' or sqlstate 'P0002' or sqlstate '55000' then
    -- The sub-block's own writes are rolled back; the counter increment above is not. Only our own words are returned
    -- (the trigger raises the same 'pro_unavailable'); anything else is unexpected and propagates.
    if sqlerrm in ('pro_unavailable', 'invalid_input', 'not_found', 'invalid_transition', 'assignment_limit') then
      return sqlerrm;
    end if;
    raise;
  end;
end $$;
revoke all on function public.assign_pro(uuid, uuid) from public, anon, authenticated;
grant execute on function public.assign_pro(uuid, uuid) to authenticated;

-- unassign_pro: the customer sends a still-pending booking back to the lead's queue ("Any available pro" in the choose-a-pro sheet).
-- CONTRACT: returns text, same shape as assign_pro. 'unassigned' on success, and also when the booking is already unassigned
-- and still 'requested' (idempotent, no write, no audit row). A business refusal is RETURNED as its word ('invalid_input',
-- 'not_found', 'invalid_transition'), so the rate counter increment commits. It still RAISES 'not_authenticated' (28000),
-- 'rate_limited' (P0001) and 42501 for a role without execute. Only the booking's customer may call it (any other caller,
-- a pro included: 'not_found'). Only status 'requested' with a pro assigned changes: an accepted booking is
-- 'invalid_transition' (the customer cannot take a job back from a pro who accepted it). Sets pro_id null (the trigger clears
-- pro_assigned_at) and leaves pro_declined_at alone: this is not a decline. Counts toward the shared rate budget. Audit
-- action 'unassign_pro' (requested -> requested, actor = caller), written by the RPC (one-shot flag, as assign_pro). It does
-- not count toward max_assignments (that counts only 'assign_pro' and 'reassign_pro').
create function public.unassign_pro(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); b public.bookings;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.rate_limit_hit(v_uid);               -- same shared budget; OUTSIDE the sub-block so a refusal still counts
  begin
    if p_booking_id is null then raise exception 'invalid_input' using errcode = '22023'; end if;
    select * into b from public.bookings x where x.id = p_booking_id and x.customer_id = v_uid for update;
    if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
    if b.status <> 'requested' then raise exception 'invalid_transition' using errcode = '55000'; end if;
    if b.pro_id is null then return 'unassigned'; end if;                                  -- idempotent
    perform set_config('cleanconnect.rpc_audited', 'on', true);                            -- this RPC writes the audit row
    update public.bookings set pro_id = null where id = p_booking_id;                      -- the trigger clears pro_assigned_at
    perform set_config('cleanconnect.rpc_audited', 'off', true);
    insert into private.booking_events (booking_id, actor, action, from_status, to_status)
    values (p_booking_id, v_uid, 'unassign_pro', 'requested', 'requested');
    return 'unassigned';
  exception when sqlstate 'P0001' or sqlstate '22023' or sqlstate 'P0002' or sqlstate '55000' then
    if sqlerrm in ('invalid_input', 'not_found', 'invalid_transition') then
      return sqlerrm;
    end if;
    raise;
  end;
end $$;
revoke all on function public.unassign_pro(uuid) from public, anon, authenticated;
grant execute on function public.unassign_pro(uuid) to authenticated;

-- my_jobs: the pro's own list. Never the address, access notes, customer id or name, property id, intent id or fees.
create function public.my_jobs()
returns table (booking_id uuid, status text, service text, addons text[], scheduled_at timestamptz, zip text,
               county text, beds int, baths numeric, property_kind text, earnings_cents int, pro_assigned_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if (select p.role from public.profiles p where p.id = v_uid) is distinct from 'pro' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select b.id, b.status, b.service, b.addons, b.scheduled_at, pr.zip, sa.county, pr.beds, pr.baths, pr.kind,
           (b.price_cents - b.commission_cents), b.pro_assigned_at
      from public.bookings b
      join public.properties pr on pr.id = b.property_id
      left join public.service_areas sa on sa.zip = pr.zip
     where b.pro_id = v_uid
       and b.scheduled_at between now() - interval '30 days' and now() + interval '1 year'
     order by b.scheduled_at
     limit 100;
end $$;
revoke all on function public.my_jobs() from public, anon, authenticated;
grant execute on function public.my_jobs() to authenticated;

-- get_job_access: the only way a pro reads the address and the access notes (R7, R8). Volatile: it writes the audit row.
create function public.get_job_access(p_booking_id uuid)
returns table (address_line text, zip text, customer_name text, scheduled_at timestamptz, access_notes text)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid   uuid := auth.uid();
  v_rules record;
  b       public.bookings;
  v_prop  public.properties;
  v_notes text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.assert_active_pro(v_uid);
  select * into v_rules from private.provider_rules();
  select * into b from public.bookings x
   where x.id = p_booking_id and x.pro_id = v_uid and x.status in ('accepted', 'in_progress')
     and now() <= x.scheduled_at + make_interval(hours => v_rules.access_ends_hours);
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  select * into v_prop from public.properties pr where pr.id = b.property_id;
  if now() between b.scheduled_at - make_interval(mins => v_rules.notes_before_minutes)
               and b.scheduled_at + make_interval(mins => v_rules.notes_after_minutes) then
    v_notes := v_prop.access_notes;
    insert into private.booking_events (booking_id, actor, action, from_status, to_status)
    values (b.id, v_uid, 'read_access_notes', b.status, b.status);
  end if;
  return query
    select v_prop.address_line, v_prop.zip,
           (select c.display_name from public.profiles c where c.id = b.customer_id),
           b.scheduled_at, v_notes;
end $$;
revoke all on function public.get_job_access(uuid) from public, anon, authenticated;
grant execute on function public.get_job_access(uuid) to authenticated;

-- complete_job: in_progress -> completed, counts the job. Never touches Stripe (capture is Penny's phase 5 rule, E4).
create function public.complete_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_status text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.assert_active_pro(v_uid);
  select b.status into v_status from public.bookings b where b.id = p_booking_id and b.pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status <> 'in_progress' then
    raise exception 'invalid_transition' using errcode = '55000', detail = v_status || ' -> completed';
  end if;
  update public.bookings set status = 'completed' where id = p_booking_id;
  update public.pros set jobs_completed = jobs_completed + 1 where id = v_uid;
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (p_booking_id, v_uid, 'complete_job', v_status, 'completed');
  return 'completed';
end $$;
revoke all on function public.complete_job(uuid) from public, anon, authenticated;
grant execute on function public.complete_job(uuid) to authenticated;

-- release_job: decline (from requested) or release (from accepted). An inactive pro can always hand work back.
create function public.release_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_status text; v_at timestamptz; v_action text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if (select p.role from public.profiles p where p.id = v_uid) is distinct from 'pro' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select b.status, b.scheduled_at into v_status, v_at
    from public.bookings b where b.id = p_booking_id and b.pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status not in ('requested', 'accepted') then
    raise exception 'invalid_transition' using errcode = '55000', detail = v_status || ' -> released';
  end if;
  v_action := case when v_status = 'requested' then 'decline_job'
                   when v_at < now() + interval '24 hours' then 'release_job_late'
                   else 'release_job' end;
  perform set_config('cleanconnect.rpc_audited', 'on', true);                               -- this RPC writes the audit row
  update public.bookings set pro_id = null, status = 'requested', pro_declined_at = now()
   where id = p_booking_id;                                                                 -- the trigger clears pro_assigned_at
  perform set_config('cleanconnect.rpc_audited', 'off', true);
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (p_booking_id, v_uid, v_action, v_status, 'requested');
  return 'released';
end $$;
revoke all on function public.release_job(uuid) from public, anon, authenticated;
grant execute on function public.release_job(uuid) to authenticated;

-- my_pro_status: one call drives the /pro/ and /pro/apply/ banners. Own rows only.
create function public.my_pro_status()
returns table (role text, application_status text, active boolean, background_check_status text, payout_status text,
               accepting_jobs boolean, has_availability boolean, payments_enabled boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return query
    select pf.role,
           (select a.status from public.pro_applications a where a.applicant_id = v_uid order by a.created_at desc limit 1),
           pr.active, pr.background_check_status, pr.payout_status, pr.accepting_jobs,
           exists (select 1 from public.pro_availability av where av.pro_id = v_uid),
           coalesce((select f.enabled from private.feature_flags f where f.name = 'payments_enabled'), true)
      from public.profiles pf
      left join public.pros pr on pr.id = pf.id
     where pf.id = v_uid;
end $$;
revoke all on function public.my_pro_status() from public, anon, authenticated;
grant execute on function public.my_pro_status() to authenticated;

-- ------------------------------------------------------------------------- 5.2 accept_job and start_job (replaced)
-- accept_job: D11 version plus B8, the date check and step 6b (payments on: trust rules re-checked).
create or replace function public.accept_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); b public.bookings; v_status text; v_at timestamptz; v_secured timestamptz; v_pay boolean;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.assert_active_pro(v_uid);
  select * into b from public.bookings x where x.id = p_booking_id and x.pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  v_status := b.status; v_at := b.scheduled_at; v_secured := b.payment_secured_at;
  if v_status <> 'requested' then
    raise exception 'invalid_transition' using errcode = '55000', detail = v_status || ' -> accepted';
  end if;
  if v_at <= now() then
    raise exception 'invalid_transition' using errcode = '55000', detail = 'scheduled_at passed';
  end if;
  v_pay := coalesce((select f.enabled from private.feature_flags f where f.name = 'payments_enabled'), true);   -- missing row = on
  if v_secured is null and v_pay then
    raise exception 'payment_required';
  end if;
  -- Step 6b (W4-2, docs/specs/booking-expiry.md): payments on, the pro must still pass the trust rules, payout status
  -- included (the account can lose payouts between assignment and accept). false = trust rules only: hours, overlap and
  -- a pause do not block a pro who chose to accept. Same word as assign_pro, never the reason. Payments off: unchanged.
  if v_pay and public.pro_block_reason(v_uid, b.property_id, b.service, b.scheduled_at, b.id, false) is not null then
    raise exception 'pro_unavailable' using errcode = 'P0001';
  end if;
  update public.bookings set status = 'accepted' where id = p_booking_id;
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (p_booking_id, v_uid, 'accept_job', v_status, 'accepted');
  return 'accepted';
end $$;
revoke all on function public.accept_job(uuid) from public, anon, authenticated;
grant execute on function public.accept_job(uuid) to authenticated;

-- start_job: B8, and only inside the start window.
create or replace function public.start_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_rules record; v_status text; v_at timestamptz;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.assert_active_pro(v_uid);
  select * into v_rules from private.provider_rules();
  select b.status, b.scheduled_at into v_status, v_at
    from public.bookings b where b.id = p_booking_id and b.pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status <> 'accepted' then
    raise exception 'invalid_transition' using errcode = '55000', detail = v_status || ' -> in_progress';
  end if;
  if now() not between v_at - make_interval(mins => v_rules.start_before_minutes)
                   and v_at + make_interval(mins => v_rules.start_after_minutes) then
    raise exception 'outside_job_window' using errcode = 'P0001';
  end if;
  update public.bookings set status = 'in_progress' where id = p_booking_id;
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (p_booking_id, v_uid, 'start_job', v_status, 'in_progress');
  return 'in_progress';
end $$;
revoke all on function public.start_job(uuid) from public, anon, authenticated;
grant execute on function public.start_job(uuid) to authenticated;
