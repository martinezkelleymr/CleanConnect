-- Phase 1, migration 4: the payments switch and booking expiry (decision D11, accepted 2026-12-10; open-request cap 10 while payments are off).
-- Source of truth: docs/specs/booking-expiry.md (Penny). Additive: never edits an applied migration.
--
-- One flag, private.feature_flags.payments_enabled, OFF until phase 5. Only the lead changes it, in the dashboard
-- SQL editor (no grant, no policy, not exposed by the API; every change is audited). A missing row reads as ON
-- (the stricter rule): a broken flag must never loosen a money rule.
--   OFF: a request is not a payment hold. It ends only when its date passes (released lazily inside the caller's own
--        create_booking call), and the cap of open requests is booking_rules().open_cap_payments_off.
--   ON : 03 5.3 rules: unpaid holds over booking_rules().hold_minutes are released, cap booking_rules().open_cap_payments_on,
--        and accept_job needs payment_secured_at (finding L-c).
-- Decisions D6 (no secret key, no service_role) holds: nothing here bypasses RLS for a client.

-- ------------------------------------------------------------------------- the constants (ONE place)
-- Marco and the lead confirm these numbers. To change one, add a new migration that does `create or replace` of this
-- function; nothing else in the code base repeats them.
create function private.booking_rules()
returns table (open_cap_payments_off int, open_cap_payments_on int, hold_minutes int)
language sql immutable set search_path = '' as $$
  select 10,   -- payments OFF: open requests per customer, counting 'requested' plus 'accepted' not yet started [A: lead confirms]
         3,    -- payments ON : unpaid 'requested' holds per customer; accepted and secured jobs do not count
         30    -- payments ON : minutes before an unpaid hold is released
$$;
revoke all on function private.booking_rules() from public, anon, authenticated;

-- ------------------------------------------------------------------------- the flag and its audit
create table private.feature_flags (
  name       text primary key check (name in ('payments_enabled')),
  enabled    boolean not null,
  updated_at timestamptz not null default now()
);
alter table private.feature_flags enable row level security;   -- no policies: only the owner reads or writes it
revoke all on private.feature_flags from public, anon, authenticated;
insert into private.feature_flags (name, enabled) values ('payments_enabled', false);

create table private.feature_flag_changes (
  id          bigint generated always as identity primary key,
  name        text not null,
  old_enabled boolean not null,
  new_enabled boolean not null,
  changed_at  timestamptz not null default now()
);
alter table private.feature_flag_changes enable row level security;   -- no policies
revoke all on private.feature_flag_changes from public, anon, authenticated;

-- Trigger-only (D6): audits every real change, and refuses a rename or a delete (a deleted row would silently mean "on").
create function private.guard_feature_flag() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'feature_flag_protected' using errcode = '42501';
  end if;
  if new.name is distinct from old.name then
    raise exception 'feature_flag_protected' using errcode = '42501';
  end if;
  new.updated_at := now();
  if new.enabled is distinct from old.enabled then
    insert into private.feature_flag_changes (name, old_enabled, new_enabled) values (old.name, old.enabled, new.enabled);
  end if;
  return new;
end $$;
revoke all on function private.guard_feature_flag() from public, anon, authenticated;
create trigger feature_flags_guard before update or delete on private.feature_flags
  for each row execute function private.guard_feature_flag();

-- The reader for signed-in clients. A missing row means "on", never "off".
create function public.payments_enabled() returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return coalesce((select f.enabled from private.feature_flags f where f.name = 'payments_enabled'), true);
end $$;
revoke all on function public.payments_enabled() from public, anon, authenticated;
grant execute on function public.payments_enabled() to authenticated;

-- ------------------------------------------------------------------------- create_booking
-- Same signature and result as 20261210100200. Changed: the release step and the cap step read the flag.
create or replace function public.create_booking(p_property_id uuid, p_service text, p_scheduled_at timestamptz,
                                                  p_addons text[] default '{}')
returns table (booking_id uuid, price_cents int, booking_fee_cents int, total_cents int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid   uuid := auth.uid();
  v_pay   boolean;
  v_cap   int;
  v_rules record;
  v_prop  public.properties;
  v_quote record;
  v_open  int;
  v_id    uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  p_addons := coalesce(p_addons, '{}');
  if p_property_id is null or p_service is null or p_scheduled_at is null
     or cardinality(p_addons) > 10
     or (select count(distinct x) from unnest(p_addons) as x) <> cardinality(p_addons) then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  -- Serialise this caller's concurrent calls, so two parallel requests cannot both pass the cap below.
  perform 1 from public.profiles p where p.id = v_uid for update;
  if not found then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into v_prop from public.properties pr where pr.id = p_property_id and pr.owner_id = v_uid;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;

  select * into v_rules from private.booking_rules();
  v_pay := coalesce((select f.enabled from private.feature_flags f where f.name = 'payments_enabled'), true);
  if v_pay then
    -- Payments on: an unpaid request is a checkout. Release the caller's own holds older than hold_minutes.
    with released as (
      update public.bookings b set status = 'expired'
       where b.customer_id = v_uid and b.status = 'requested' and b.payment_secured_at is null
         and b.created_at < now() - make_interval(mins => v_rules.hold_minutes)
      returning b.id)
    insert into private.booking_events (booking_id, actor, action, from_status, to_status)
    select r.id, v_uid, 'expire_stale_hold', 'requested', 'expired' from released r;
    v_cap := v_rules.open_cap_payments_on;
    select count(*) into v_open from public.bookings b
     where b.customer_id = v_uid and b.status = 'requested' and b.payment_secured_at is null;
  else
    -- Payments off: a request waits for a pro. It ends only when its date has passed with nobody accepting.
    with released as (
      update public.bookings b set status = 'expired'
       where b.customer_id = v_uid and b.status = 'requested' and b.payment_secured_at is null
         and b.scheduled_at <= now()
      returning b.id)
    insert into private.booking_events (booking_id, actor, action, from_status, to_status)
    select r.id, v_uid, 'expire_past_request', 'requested', 'expired' from released r;
    v_cap := v_rules.open_cap_payments_off;
    -- Open = waiting for a pro, or accepted and not started yet (a future date: an accepted job whose date has passed
    -- never frees a slot by itself, so it must not become a lifetime lock).
    select count(*) into v_open from public.bookings b
     where b.customer_id = v_uid and b.status in ('requested', 'accepted') and b.scheduled_at > now();
  end if;
  if v_open >= v_cap then raise exception 'open_booking_limit'; end if;

  if p_scheduled_at <= now() or p_scheduled_at > now() + interval '1 year' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'scheduled_at';
  end if;
  select * into v_quote from public.quote_price(p_service, v_prop.beds, v_prop.baths, p_addons);
  begin
    insert into public.bookings (customer_id, property_id, service, addons, scheduled_at, status,
                                 price_cents, booking_fee_cents, commission_cents)
    values (v_uid, v_prop.id, p_service, p_addons, p_scheduled_at, 'requested',
            v_quote.price_cents, v_quote.booking_fee_cents, round(v_quote.price_cents * 0.13)::int)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'slot_unavailable';
  end;
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (v_id, v_uid, 'create_booking', null, 'requested');
  return query select v_id, v_quote.price_cents, v_quote.booking_fee_cents, v_quote.total_cents;
end $$;
revoke all on function public.create_booking(uuid, text, timestamptz, text[]) from public, anon, authenticated;
grant execute on function public.create_booking(uuid, text, timestamptz, text[]) to authenticated;

-- ------------------------------------------------------------------------- accept_job (finding L-c)
-- Payments on: only a secured booking can be accepted. Payments off: unchanged. (The provider-model migration that
-- follows replaces this function again, adding the B8 checks.)
create or replace function public.accept_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_role text; v_status text; v_secured timestamptz;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select p.role into v_role from public.profiles p where p.id = v_uid;
  if v_role is distinct from 'pro' then raise exception 'forbidden' using errcode = '42501'; end if;
  select b.status, b.payment_secured_at into v_status, v_secured
    from public.bookings b where b.id = p_booking_id and b.pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status <> 'requested' then
    raise exception 'invalid_transition' using errcode = '55000', detail = v_status || ' -> accepted';
  end if;
  if v_secured is null and coalesce((select f.enabled from private.feature_flags f where f.name = 'payments_enabled'), true) then
    raise exception 'payment_required';
  end if;
  update public.bookings set status = 'accepted' where id = p_booking_id;
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (p_booking_id, v_uid, 'accept_job', v_status, 'accepted');
  return 'accepted';
end $$;
revoke all on function public.accept_job(uuid) from public, anon, authenticated;
grant execute on function public.accept_job(uuid) to authenticated;
