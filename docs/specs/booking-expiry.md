# Booking expiry until payments go live

> Owner: payments-engineer (Penny). Date: 2026-12-10. Status: **proposal for the project lead. D11 below is pending lead approval; nothing here is decided until the lead approves it.**
> Inputs: `supabase/migrations/20261210100200_booking_rpcs.sql`, `docs/03-architecture.md` §5.3, [ADR 0002](../adr/0002-stripe-webhook-verification.md) §8.4 and §8.7, `docs/07-build-plan.md` (N2, L-c, phase 5), `knowledge/payments-engineer/`.
> Verified: the migration in section 5 and the pgTAP cases in section 6 were run against a throwaway local Postgres 16 with the repo's own harness (`supabase/tests/run-local.sh`, on a copy of `supabase/`): the 222 existing assertions still pass once the two edits in 6.2 are made, plus 41 new ones (flag) and 8 more (go-live script) = **271 passing**. No live Supabase project was touched. Rowan still owns the real file, its timestamp and the real test run.

## 1. Recommendation (read this first)

1. **Add one switch, `payments_enabled`, off until phase 5 ships.** It lives in a table nobody can reach through the API (`private.feature_flags`). Only the lead changes it, in the Supabase SQL editor.
2. **While it is off, an unpaid request is a request, not a checkout.** The 30-minute release does not apply. A request stays `requested` until a pro accepts, the customer cancels it, or **its date passes** (it is then released the next time that customer books). This is what stops "Expired" from appearing on real requests.
3. **While it is off, the cap of open unpaid requests is 10, not 3.** Without the 30-minute release the cap of 3 would become a lifetime lock: a host with four properties could never book a fourth turnover until a pro accepted one. Ten is a proposal (**[A]**, Marco and the lead confirm); it still bounds rows and abuse, and the Blobs limit of 10 creations an hour stays in front of it.
4. **While it is on (phase 5), nothing changes from 03 §5.3:** 30-minute release of unpaid holds, cap of 3, and `accept_job` requires a secured payment (L-c). All three switch together, with one statement, so go-live cannot leave a half state.
5. **Going live is a script, not a toggle** (section 7): in one transaction it closes every unpaid request, then turns the flag on. A pre-flight query blocks it if any unpaid booking is already past `requested`.
6. N2 is unaffected (nothing is secured while payments are off, so `fee_applies` can never fire). The 3-cap does not disappear; it is stricter when payments are on and looser (10) when they are off.

## 2. What happens today (facts)

- `create_booking` (migration `20261210100200`) first sets the caller's own `requested` bookings with `payment_secured_at is null` and `created_at < now() - 30 minutes` to `expired`, then refuses a fourth open unpaid booking with `open_booking_limit`.
- Nothing ever sets `payment_secured_at` (phase 5 is not built), so **every** request is "unpaid". A customer who asks for a clean and books again 31 minutes later, or the next day, finds the first request `expired` and sees "Expired". The 30 minutes are a *checkout window* (03 §5.3: "release the slot if the customer abandons payment"); with no checkout there is nothing to abandon.
- Expired is final (forward-only, ADR 0002 §3). The requests already expired on the live site stay expired; the customer books again. The lead can count them: `select count(*) from private.booking_events where action = 'expire_stale_hold';`.

## 3. The rule, side by side

| | Payments off (default, until phase 5) | Payments on (phase 5) |
|---|---|---|
| Release of an unpaid `requested` booking | When `scheduled_at <= now()` (audit action `expire_past_request`) | When `created_at` is over 30 minutes old (audit action `expire_stale_hold`) |
| When the release runs | Lazily, inside the caller's own `create_booking` call (own rows only) | Same |
| Cap of open unpaid (`requested`, `payment_secured_at is null`) | **10** (`open_booking_limit`) | **3** (`open_booking_limit`) |
| A booking with `payment_secured_at` set | Never released, never counted | Same |
| `accept_job` | Works on an unpaid request (today's behavior) | Needs `payment_secured_at`, else `payment_required` (L-c) |
| `cancel_booking` | Free at any time on an unpaid request. `fee_applies` cannot fire (nothing is secured) | Free on an unpaid request; a secured one inside 24 h still gets `fee_applies` until the N2 charge path exists |
| Stripe | No PaymentIntent is created | `bookings-create` creates and attaches one (ADR 0002 §8.7) |

The 30 minutes and the 3 stay as 03 §5.3 suggests. I confirm them for payments-on **[A: Penny's judgement, Marco confirms]**: a Payment Element checkout takes a few minutes, so 30 is generous, and three unpaid checkouts at once is already unusual even for a host who books several properties (each is paid or abandoned within the window).

## 4. Options considered

| Option | Verdict |
|---|---|
| A. Leave it | Rejected. It shows "Expired" on real requests. |
| B. Delete the 30-minute rule now, bring it back in phase 5 | Rejected. The cap of 3 becomes a permanent lock, and bringing the rule back is a second code change that is easy to forget or to get wrong at the moment money starts moving. |
| C. A long expiry (for example 30 days) | Rejected. An arbitrary number; still a lock after the third request; still wrong when a pro takes longer. |
| D. A Netlify env var `PAYMENTS_ENABLED` | Rejected as the rule. A user's token can call `create_booking` straight through PostgREST (03 §5.3, finding M4), so the limit must live in SQL. An env var as well would be a second source of truth that can disagree with the database. |
| **E. A flag in a private table, read by the SQL functions (chosen)** | One source of truth, enforced where the limits already live, changeable only by the lead, audited, and one statement at go-live. |

## 5. The SQL (for Rowan)

New migration, **never an edit of `20261210100200`** (it is applied): `supabase/migrations/<timestamp after the last applied>_payments_flag.sql`. `create_booking` keeps its signature and result, so no function or page has to change together with it. `accept_job` also keeps its signature. The only new client-visible pieces are `public.payments_enabled()` and the error word `payment_required`.

```sql
-- Payments switch (docs/specs/booking-expiry.md). One flag, read only by security definer functions.
-- Off (the default, until phase 5 ships): a request is not a payment hold, so the 30-minute expiry does not apply.
-- On: the 03 5.3 rules apply (30-minute release of unpaid holds, cap of 3, accept_job needs a secured payment).
-- Only the project lead changes it, in the dashboard SQL editor. No grant, no policy, not exposed by the API.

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

-- Trigger-only (D6): audits every change, and refuses a rename or a delete (a deleted row would silently mean "on").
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

-- The reader. A missing row means "on" (the stricter rule), never "off".
create function public.payments_enabled() returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return coalesce((select f.enabled from private.feature_flags f where f.name = 'payments_enabled'), true);
end $$;
revoke all on function public.payments_enabled() from public, anon, authenticated;
grant execute on function public.payments_enabled() to authenticated;

-- create_booking: same signature and result as 20261210100200. Changed: steps "release" and "cap" read the flag.
create or replace function public.create_booking(p_property_id uuid, p_service text, p_scheduled_at timestamptz,
                                                  p_addons text[] default '{}')
returns table (booking_id uuid, price_cents int, booking_fee_cents int, total_cents int)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid   uuid := auth.uid();
  v_pay   boolean;
  v_cap   int;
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
  perform 1 from public.profiles p where p.id = v_uid for update;
  if not found then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into v_prop from public.properties pr where pr.id = p_property_id and pr.owner_id = v_uid;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;

  v_pay := public.payments_enabled();
  v_cap := case when v_pay then 3 else 10 end;
  if v_pay then
    -- Payments on: an unpaid request is a checkout. Release the caller's own holds older than 30 minutes.
    with released as (
      update public.bookings b set status = 'expired'
       where b.customer_id = v_uid and b.status = 'requested' and b.payment_secured_at is null
         and b.created_at < now() - interval '30 minutes'
      returning b.id)
    insert into private.booking_events (booking_id, actor, action, from_status, to_status)
    select r.id, v_uid, 'expire_stale_hold', 'requested', 'expired' from released r;
  else
    -- Payments off: a request waits for a pro. It ends only when its date has passed with nobody assigned.
    with released as (
      update public.bookings b set status = 'expired'
       where b.customer_id = v_uid and b.status = 'requested' and b.payment_secured_at is null
         and b.scheduled_at <= now()
      returning b.id)
    insert into private.booking_events (booking_id, actor, action, from_status, to_status)
    select r.id, v_uid, 'expire_past_request', 'requested', 'expired' from released r;
  end if;
  select count(*) into v_open from public.bookings b
   where b.customer_id = v_uid and b.status = 'requested' and b.payment_secured_at is null;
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

-- accept_job (finding L-c): with payments on, only a secured booking can be accepted. With payments off, unchanged.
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
  if v_secured is null and public.payments_enabled() then raise exception 'payment_required'; end if;
  update public.bookings set status = 'accepted' where id = p_booking_id;
  insert into private.booking_events (booking_id, actor, action, from_status, to_status)
  values (p_booking_id, v_uid, 'accept_job', v_status, 'accepted');
  return 'accepted';
end $$;
```

### 5.1 Why each piece is shaped this way

- **`private.feature_flags`**: in `private` (not exposed by the API, `revoke all` from `public`, `anon` and `authenticated`, RLS on with no policy). Nobody can read or write it through the API: not a browser, not a Netlify Function (they hold only the publishable key, D6), not the Agent Console (it does not touch Supabase, and `supabase/**` is on its deny list). **Only the project owner role can change it, which means the lead in the dashboard SQL editor** (or the Table Editor, which uses the dashboard's own database role).
- **`check (name in ('payments_enabled'))`**: a new flag needs a migration and a review, never an ad hoc insert.
- **`private.guard_feature_flag()`** is trigger-only (D6 allows that in `private`). It audits each real change in `private.feature_flag_changes`, and refuses a rename or a delete: a deleted row would otherwise silently turn the rules **on**.
- **A missing row reads as `true` (on).** On means the stricter rule (holds are released, accepting needs a payment). A broken flag must never loosen a money rule.
- **`public.payments_enabled()`** is a `security definer` function in `public` because the front end and `bookings-create` need to read the state, and `private` is not reachable. `authenticated` only; `anon` has no execute, so **the named `anon` exception list of the 06 §13 catch-all test does not change** (`keepalive`, `quote_price`; `apply_stripe_event` joins in phase 5). The definer count in test 06 goes from 4 to **5**.
- **Race at the flip:** `create_booking` reads the flag after it locks the caller's profile row. The go-live script locks `public.bookings` against writers while it closes the unpaid requests and flips, so the sweep sees every request committed before the flip. A call that was already running when the lock was taken is the one exception: it finishes under the old rule, and `bookings-create` (which reads the flag after `create_booking`) then gives it a PaymentIntent, so it follows the payments-on rules from the next call. That is harmless.
- **Not in this migration:** `create_booking` returning the PaymentIntent ids of the holds it released (ADR 0002 §8.4 step 1). No PaymentIntent exists yet, and changing a `returns table` forces `drop function` plus new grants and a matching change in `bookings-create`. That belongs to the phase 5 migration (section 8).

## 6. Tests (for Rowan; Tessa reviews)

### 6.1 Who can change it, and what it changes: new file `supabase/tests/database/07_payments_flag.test.sql` (41 assertions in my draft)

| # | Case | Expected |
|---|---|---|
| 1 | Fresh database | one row, `payments_enabled`, `enabled = false` |
| 2 | RLS on `feature_flags` and `feature_flag_changes` | true for both |
| 3 | `has_table_privilege` for `anon` and `authenticated`: select, insert, update, delete | all false, on both tables |
| 4 | Insert of `name = 'something_else'` as owner | `23514` (check constraint) |
| 5 | Rename the flag; delete the row (as owner) | `42501 feature_flag_protected`, both |
| 6 | As `authenticated`: `update private.feature_flags` and `select` from it | `42501`, both |
| 7 | As `anon`: `update private.feature_flags` | `42501` |
| 8 | `authenticated` calls `public.payments_enabled()` | `false` |
| 9 | `anon` calls `public.payments_enabled()` | `42501` |
| 10 | `payments_enabled` is `security definer` with `search_path=""` | true |
| 11 | **Off:** a 31-minute-old unpaid request, then `create_booking` | the old one is still `requested` (this was the bug) |
| 12 | **Off:** an unpaid request whose date has passed | `expired`, one `expire_past_request` event, no `expire_stale_hold` event |
| 13 | **Off:** a **secured** request whose date has passed | untouched |
| 14 | **Off:** another user's past-date request when A books | untouched |
| 15 | **Off:** A reaches 10 open unpaid requests; the 11th | 10 succeed (counting the old one), the 11th is `open_booking_limit` |
| 16 | **Off:** a pro accepts an unpaid request | `accepted` |
| 17 | Flip to on as owner; flip again to the same value | one `feature_flag_changes` row, then still one |
| 18 | **On:** `accept_job` on an unpaid request; on a secured one | `payment_required`; `accepted`; the refused one is unchanged |
| 19 | **On:** a request under 30 minutes old when the caller books | not released |
| 20 | **On:** a request over 30 minutes old (and one 6 days old) when the caller books | `expired`, `expire_stale_hold` events |
| 21 | **Missing row** (trigger disabled in the test, row deleted) | `payments_enabled()` returns `true` |

The payments-on cap of 3 and the 30-minute release are proved by the existing `04_booking_limits.test.sql` once it turns the flag on (6.2).

### 6.2 Two edits to existing tests (they would fail otherwise; I ran both)

- `04_booking_limits.test.sql`: after `select plan(16);` add `update private.feature_flags set enabled = true where name = 'payments_enabled';` with the comment "these are the payments-on rules". The 16 assertions stay as they are.
- `06_keepalive_and_catch_all.test.sql`: the definer count `4` becomes `5` (add `payments_enabled` to the label), and the private-tables list becomes `array['booking_events', 'feature_flag_changes', 'feature_flags', 'role_changes']`. The `anon` list stays `['keepalive', 'quote_price']`; the "no function in `private` is executable by a client role, all pin `search_path`" assertion already covers `guard_feature_flag`.
- Tests 01 to 03 and 05 pass unchanged (05 accepts unpaid requests, which is correct with the flag off).

### 6.3 Go-live script: new file `supabase/tests/database/08_payments_go_live.test.sql` (8 assertions)

Runs the section 7 script as the owner and checks: the pre-flight returns 0; the two unpaid requests become `expired`; a secured request and a cancelled booking are untouched; two `go_live_expire` events; the flag is on; the flip is audited; `payments_enabled()` returns `true` for a signed-in user. **Keep the test copy of the block between `begin` and `commit` identical to section 7** (the one place the same SQL exists twice).

## 7. Going live (the lead, after phase 5 is signed off)

**Do not run this before** every item is true: the webhook, `attach_payment`, `_lib/stripe-writes.ts` and `release_hold` are built, reviewed by Argus and Tessa, and passing; the live-mode Stripe values are set in the Production context only; the Supabase Pro upgrade and the legal and tax advice (README key decision 8) are done; section 8 item 4 (bookings more than 7 days ahead) is decided. Flipping the flag **earlier** brings the "Expired" bug back, because customers would still have no way to pay.

1. **Pre-flight.** Must return **0**. If not, those jobs are already accepted with no payment and need a manual decision by the lead (finish them off-platform and mark them, or cancel them); do not continue.
2. **Run the script** (one transaction, in the SQL editor). Customers who had an unpaid request see it as expired and book again with payment; send them the EN/ES notice from the lead's channel (there is no email feature yet).
3. **Read it back:** `select name, enabled from private.feature_flags;` and `select * from private.feature_flag_changes order by id desc limit 1;`
4. **Smoke test in live mode** with a real small hold, per 07 phase 5 (book, hold, `payment_secured_at` set, a pro accepts, cancel to release).

```sql
-- 1. Pre-flight. Must return 0. A non-zero count means jobs are already past 'requested' with no payment.
select count(*) as unpaid_past_requested from public.bookings
 where payment_secured_at is null and status in ('accepted', 'in_progress', 'completed', 'disputed');

-- 2. The script (run it as one block).
begin;
lock table public.bookings in share row exclusive mode;
with closed as (
  update public.bookings set status = 'expired'
   where status = 'requested' and payment_secured_at is null
  returning id)
insert into private.booking_events (booking_id, actor, action, from_status, to_status)
select id, null, 'go_live_expire', 'requested', 'expired' from closed;
update private.feature_flags set enabled = true where name = 'payments_enabled';
commit;
```

**Roll back (emergency only):** `update private.feature_flags set enabled = false where name = 'payments_enabled';`. This relaxes the release rule and the cap again and lets a pro accept an unpaid request. It does **not** cancel any hold already placed, and an intent that is already attached can still be paid and secured by the webhook. Pair it with the Stripe-side kill switch (turn off the Stripe routes, Nell's layer) and release open holds through `release_hold`. A flip in either direction is one audit row.

## 8. How expiry returns with payments (phase 5)

1. **Same rules, one switch.** After the script, `create_booking` expires an unpaid request over 30 minutes old and caps open unpaid at 3; `accept_job` needs `payment_secured_at` (L-c). L-c is therefore **done in this migration and inert until go-live**; the build plan row can say "done, behind `payments_enabled`" instead of "phase 5".
2. **The hold behind an expired booking (ADR 0002 §8.4).** Expiry is lazy, and a customer can still confirm a PaymentIntent after the booking expired. Layers, unchanged: (a) when `create_booking` expires stale rows, it must also **return their stored PaymentIntent ids** so `bookings-create` cancels each through `_lib/stripe-writes.ts` (`checkStoredIntent(booking, 'cancel')`, key `booking-<id>-release`); (b) a payment secured for an `expired` or `cancelled` booking is recorded as `needs_cancel` (never revived) and the customer's cancel path calls `release_hold`. Item (a) needs a **phase 5 migration** that drops and recreates `create_booking` with one more result column (`released_intents text[]`), the same grants and the same flag logic. This spec deliberately leaves the signature alone today.
3. **N2.** `cancel_booking` keeps refusing a late cancel of a secured booking (`fee_applies`) until the trusted charge path exists (Penny, Rowan, Lloyd). That path is phase 5 and independent of the flag.
4. **Open point to decide before go-live: jobs booked more than 7 days ahead.** A card hold lasts about 7 days (`knowledge/payments-engineer/docs/stripe-holds-refunds-disputes.md`), and the booking window is up to a year. For far-out jobs the plan is to save the card with a SetupIntent and create the hold about 24 hours before (the scheduled data job of O7). ADR 0002 §4 allows only `payment_intent.*` events, so a SetupIntent success would **not** set `payment_secured_at`, and under the 30-minute rule such a booking would expire. Phase 5 must either (a) limit the bookable window to 7 days while payments are on, as a third rule behind the same flag, or (b) add `setup_intent.succeeded` to the allow-list with its own transition. I recommend (a) at launch (hosts book short turnovers), and (b) later. Marco and the lead decide.
5. **A scheduled sweep (O7)** that expires stale rows for customers who never come back is still optional and still not needed: an unpaid row only matters when its owner books again, because the slot index is per property and the property is the caller's own.

## 9. Effects on other work (not changed by this file)

- **`bookings-create` (Vera, Nell; today a stub):** answers `201` with `status: "requested"` and `stripe: null` while the flag is off, and calls `public.payments_enabled()` (with the user's token) in phase 5 to decide whether to create the PaymentIntent. New error word to map in `_lib/http.ts`: `payment_required` (from `accept_job`) → `409`. `open_booking_limit` stays `409`.
- **Booking pages (Piper, Wren):** read `payments_enabled()` after sign-in (it is `authenticated` only). Off: the button says "Send request", there is no payment step and no price-due-now line. A `requested` row whose date has passed is displayed as "Not filled" even before the next `create_booking` releases it (display only).
- **Proposed strings** (Wren owns the final text; Spanish uses *usted*, like the auth copy; **pending Wren, and Maria if she wants to review non-auth Spanish**):

| Key | EN | ES |
|---|---|---|
| `booking.requested.noPay.title` | Request sent | Solicitud enviada |
| `booking.requested.noPay.body` | You have not been charged. We will tell you when a pro accepts. | Todavía no se le ha cobrado nada. Le avisaremos cuando un profesional la acepte. |
| `booking.status.requested` | Waiting for a pro | Esperando a un profesional |
| `booking.status.expired.date` | Not filled before its date | No se atendió antes de su fecha |
| `booking.status.expired.hold` | Released: payment was not completed in time | Liberada: el pago no se completó a tiempo |
| `booking.error.open_booking_limit` | You have too many open requests. Cancel one, or wait until a pro accepts, then try again. | Tiene demasiadas solicitudes abiertas. Cancele una o espere a que un profesional acepte, e inténtelo de nuevo. |

- **Docs to update when D11 is approved** (outside this file; I did not edit them): `docs/03-architecture.md` §5.3 (the two limits become "rules with a payments-on and a payments-off value" and `create_booking` steps 5 and 6), `docs/07-build-plan.md` (phase 1 task 3 "production flag off until phase 5", and the L-c row), `docs/06-security.md` §13 (definer count 5, `private` tables), `docs/adr/0002-stripe-webhook-verification.md` §8.4 (point 1 is a phase 5 migration), `knowledge/payments-engineer/docs/` (add the flag; **`agent-builder` owns that folder**).

## 10. Draft D11 for `docs/decisions.md` (pending lead approval)

Table row, to follow D10:

> | D11 | 2026-12-10 | **Booking requests without payment until payments go live (finding: live requests showed "Expired").** One flag, `private.feature_flags.payments_enabled`, **off** by default and changed **only by the lead in the Supabase SQL editor** (no grant, no function, browser or console can change it; every change is audited in `private.feature_flag_changes`). **While off:** a request stays `requested` until a pro accepts it, the customer cancels it or its date passes; the 30-minute release of 03 §5.3 does not apply; the cap of open unpaid requests is **10** (proposed, **[A]**); `accept_job` does not need a payment. **While on (phase 5):** the 03 §5.3 rules apply unchanged (30-minute release, cap of 3) and `accept_job` requires `payment_secured_at` (L-c). Going live is the script in [booking-expiry.md](specs/booking-expiry.md) §7: it closes every unpaid request and turns the flag on in one transaction, and only after phase 5 is signed off. A missing flag row reads as **on**. Refines 03 §5.3; does not change D1 to D10. | **Pending lead approval** |

Consequences block, to follow "### D10: Launch settings":

> ### D11: Booking requests before payments
> - The flag table lives in `private` and no secret key is involved (D6). `public.payments_enabled()` is a `security definer` function executable by `authenticated` only; the 06 §13 `anon` exception list does not change. The definer count in the catch-all test becomes 5.
> - Until payments go live, a customer's request is not a payment hold, so it is never shown as "Expired" because of time. Requests that nobody accepts end only when their date passes.
> - The cap of 10 is a proposal; the lead may choose another number before the migration is applied (it is one constant in `create_booking`).
> - Turning the flag on before phase 5 is signed off brings the "Expired" problem back. The go-live pre-flight and the section 7 checklist exist to prevent that.

## 11. Decisions and checks needed

| Who | What |
|---|---|
| **Lead** | Approve or change D11. Confirm the cap of 10 while off. Confirm that unpaid booking requests are wanted at launch (07 phase 1 task 3 says "unless Marco wants unpaid booking requests at launch"). |
| **Marco** | Confirm 30 minutes and 3 for payments-on, the 10 for payments-off, the "Not filled" wording, and what happens to a request nobody answers (there is no pro-assignment flow yet; the migration comment calls it deferred, so until then the lead assigns by SQL). |
| **Rowan** | Write the migration (section 5) and the tests (section 6); run `supabase db reset` and `supabase test db`. |
| **Argus** | Review the flag as a money-rule control (who can change it, the audit, "missing row = on"), the new `anon`-free reader, and that `supabase/**` stays on the console deny list so no proposal can flip the flag by migration. |
| **Tessa** | Review the tests; add the go-live script test; confirm the `04` and `06` edits. |
| **Nell, Vera** | `payment_required` → `409` in `_lib/http.ts`; `bookings-create` stub returns `stripe: null` while off. |
| **Piper, Wren** | The off-mode booking UI and the strings above. |
| **agent-builder** | Add the flag to `knowledge/payments-engineer/` and the `stripe-connect-payments` skill after D11 is approved. |
