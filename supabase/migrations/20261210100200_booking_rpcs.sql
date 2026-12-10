-- Phase 1, migration 3: quote_price, create_booking, accept_job, start_job, cancel_booking, keepalive.
-- Source of truth: docs/03-architecture.md section 5.3 and 5.5, docs/06-security.md section 13.
-- Shape reused from knowledge/supabase-integration-expert/examples/01-bookings-rls.sql, plus the 5.3 limits
-- (caller lock, 30-minute stale-hold release, cap of 3 open unpaid bookings, 10 add-ons, role check).
-- Every definer RPC: set search_path = '', schema-qualified names, auth.uid() checked first,
-- execute revoked from public, anon and authenticated, then granted to authenticated only.
-- Error messages are stable words the functions map to HTTP codes: not_authenticated (28000), forbidden (42501),
-- not_found (P0002), invalid_input (22023), invalid_transition (55000), open_booking_limit, slot_unavailable,
-- fee_applies (P0001).

-- ------------------------------------------------------------------------- quote_price
-- security invoker: runs under the caller's RLS (it sees only active prices). Used by the public quote route
-- AND by create_booking, so the quoted and the charged amounts cannot drift. The fee rule (7%, minimum $5) is a
-- placeholder for Penny's exact rule; it lives here and nowhere else.
create function public.quote_price(p_service text, p_beds int, p_baths numeric, p_addons text[] default '{}')
returns table (price_cents int, booking_fee_cents int, total_cents int)
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  v_svc   public.service_prices;
  v_n     int;
  v_sum   bigint;
  v_price int;
  v_fee   int;
begin
  p_addons := coalesce(p_addons, '{}');
  if p_service is null or p_beds is null or p_baths is null
     or p_beds not between 0 and 20 or p_baths not between 0 and 20
     or cardinality(p_addons) > 10
     or (select count(distinct x) from unnest(p_addons) as x) <> cardinality(p_addons) then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  select * into v_svc from public.service_prices s where s.kind = 'service' and s.active and s.code = p_service;
  if not found then raise exception 'invalid_input' using errcode = '22023', detail = 'service'; end if;
  select count(*), coalesce(sum(a.price_cents), 0) into v_n, v_sum
    from public.service_prices a where a.kind = 'addon' and a.active and a.code = any (p_addons);
  if v_n <> cardinality(p_addons) then raise exception 'invalid_input' using errcode = '22023', detail = 'addon'; end if;
  v_price := (v_svc.price_cents + p_beds * v_svc.per_bed_cents + ceil(p_baths)::int * v_svc.per_bath_cents + v_sum)::int;
  v_fee   := greatest(round(v_price * 0.07), 500)::int;
  return query select v_price, v_fee, v_price + v_fee;
end $$;
revoke all on function public.quote_price(text, int, numeric, text[]) from public, anon, authenticated;
grant execute on function public.quote_price(text, int, numeric, text[]) to anon, authenticated;

-- ------------------------------------------------------------------------- create_booking
create function public.create_booking(p_property_id uuid, p_service text, p_scheduled_at timestamptz,
                                       p_addons text[] default '{}')
returns table (booking_id uuid, price_cents int, booking_fee_cents int, total_cents int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid   uuid := auth.uid();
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
  -- Owned by the caller, or not found: one error for "missing" and "not yours", so nothing leaks.
  select * into v_prop from public.properties pr where pr.id = p_property_id and pr.owner_id = v_uid;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  -- Release stale holds: the caller's own unpaid requests older than 30 minutes become 'expired',
  -- which frees both the cap and the slot (the slot index ignores 'expired').
  with released as (
    update public.bookings b set status = 'expired'
     where b.customer_id = v_uid and b.status = 'requested' and b.payment_secured_at is null
       and b.created_at < now() - interval '30 minutes'
    returning b.id)
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  select r.id, v_uid, 'expire_stale_hold', 'requested', 'expired' from released r;
  select count(*) into v_open from public.bookings b
   where b.customer_id = v_uid and b.status = 'requested' and b.payment_secured_at is null;
  if v_open >= 3 then raise exception 'open_booking_limit'; end if;
  -- Bookable window: a placeholder for Marco's and Penny's rules (in the future, within a year).
  if p_scheduled_at <= now() or p_scheduled_at > now() + interval '1 year' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'scheduled_at';
  end if;
  -- The size comes from the property row, never from the caller. quote_price refuses a missing size,
  -- an unknown or inactive service or add-on, duplicates and more than 10 add-ons.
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

-- ------------------------------------------------------------------------- accept_job, start_job
-- One narrow action each. The caller must have profiles.role = 'pro' AND be the ASSIGNED pro, and the current
-- status must allow the move (requested -> accepted -> in_progress). The row is locked so two calls cannot both win.
-- How a pro gets assigned is not designed yet (deferred); L-c (require payment_secured_at) is a phase 5 item.
create function public.accept_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_role text; v_status text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select p.role into v_role from public.profiles p where p.id = v_uid;
  if v_role is distinct from 'pro' then raise exception 'forbidden' using errcode = '42501'; end if;
  select b.status into v_status from public.bookings b where b.id = p_booking_id and b.pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status <> 'requested' then
    raise exception 'invalid_transition' using errcode = '55000', detail = v_status || ' -> accepted';
  end if;
  update public.bookings set status = 'accepted' where id = p_booking_id;
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (p_booking_id, v_uid, 'accept_job', v_status, 'accepted');
  return 'accepted';
end $$;
revoke all on function public.accept_job(uuid) from public, anon, authenticated;
grant execute on function public.accept_job(uuid) to authenticated;

create function public.start_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_role text; v_status text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select p.role into v_role from public.profiles p where p.id = v_uid;
  if v_role is distinct from 'pro' then raise exception 'forbidden' using errcode = '42501'; end if;
  select b.status into v_status from public.bookings b where b.id = p_booking_id and b.pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status <> 'accepted' then
    raise exception 'invalid_transition' using errcode = '55000', detail = v_status || ' -> in_progress';
  end if;
  update public.bookings set status = 'in_progress' where id = p_booking_id;
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (p_booking_id, v_uid, 'start_job', v_status, 'in_progress');
  return 'in_progress';
end $$;
revoke all on function public.start_job(uuid) from public, anon, authenticated;
grant execute on function public.start_job(uuid) to authenticated;

-- ------------------------------------------------------------------------- cancel_booking
-- The customer cancels their own booking, only while 'requested' or 'accepted'. The pro and strangers get the same
-- not_found as a missing booking. Follow-up N2 (06/07): a secured (paid) booking inside 24 hours is refused with
-- fee_applies until Penny's server-side cancellation fee exists. Refunds and fees themselves are not here.
create function public.cancel_booking(p_booking uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_status text; v_secured timestamptz; v_at timestamptz;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select b.status, b.payment_secured_at, b.scheduled_at into v_status, v_secured, v_at
    from public.bookings b where b.id = p_booking and b.customer_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_status not in ('requested', 'accepted') then
    raise exception 'invalid_transition' using errcode = '55000', detail = v_status || ' -> cancelled';
  end if;
  if v_secured is not null and v_at < now() + interval '24 hours' then
    raise exception 'fee_applies';
  end if;
  update public.bookings set status = 'cancelled' where id = p_booking;
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (p_booking, v_uid, 'cancel_booking', v_status, 'cancelled');
  return 'cancelled';
end $$;
revoke all on function public.cancel_booking(uuid) from public, anon, authenticated;
grant execute on function public.cancel_booking(uuid) to authenticated;

-- ------------------------------------------------------------------------- keepalive
-- The scheduled keep-alive (03 5.5): security invoker, returns 1, reads no table. Only anon may execute.
create function public.keepalive() returns int
language sql stable security invoker set search_path = '' as $$ select 1 $$;
revoke all on function public.keepalive() from public, anon, authenticated;
grant execute on function public.keepalive() to anon;
