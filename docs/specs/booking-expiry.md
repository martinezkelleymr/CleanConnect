# Booking expiry until payments go live

> Owner: payments-engineer (Penny). Date: 2026-12-10. Status: **proposal for the project lead. D11 below is pending lead approval; nothing here is decided until the lead approves it.**
> Inputs: `supabase/migrations/20261210100200_booking_rpcs.sql`, `supabase/migrations/20261210100300_booking_expiry.sql` (the built migration), `docs/03-architecture.md` §5.3, [ADR 0002](../adr/0002-stripe-webhook-verification.md) §8.4 and §8.7, [ADR 0003](../adr/0003-provider-model.md) §8 (payments and a changing pro, W4-2) and §12.2 (F14), `docs/07-build-plan.md` (N2, L-c, phase 5), `knowledge/payments-engineer/`.
> Verified: the migration in section 5 and the pgTAP cases in section 6 were run against a throwaway local Postgres 16 with the repo's own harness (`supabase/tests/run-local.sh`, on a copy of `supabase/`): the 222 existing assertions still pass once the two edits in 6.2 are made, plus 41 new ones (flag) and 8 more (go-live script) = **271 passing**. No live Supabase project was touched. Rowan still owns the real file, its timestamp and the real test run.
> **Revision 2026-12-10 (Wave 4 follow-up; text only, not run):** the payments-off cap now counts `requested` plus `accepted` with a future date (as built); the false claim of a Blobs limit in front of `create_booking` is removed (Argus); the go-live pre-flight counts open work only (Lloyd F14); W4-2 (a changing pro, Argus) is a go-live precondition. The SQL in section 5 and the cases in 6 and 7 are updated to match; **the changed test cases were not run**, Rowan and Tessa run them.

## 1. Recommendation (read this first)

1. **Add one switch, `payments_enabled`, off until phase 5 ships.** It lives in a table nobody can reach through the API (`private.feature_flags`). Only the lead changes it, in the Supabase SQL editor.
2. **While it is off, an unpaid request is a request, not a checkout.** The 30-minute release does not apply. A request stays `requested` until a pro accepts, the customer cancels it, or **its date passes** (it is then released the next time that customer books). This is what stops "Expired" from appearing on real requests.
3. **While it is off, the cap is 10 open requests, not 3.** "Open" is `requested` plus `accepted` with a date still ahead (as built: a started job never counts, and an accepted job whose date has passed does not become a lifetime lock). Without the 30-minute release the cap of 3 would be a lifetime lock: a host with four properties could never book a fourth turnover until a pro accepted one. Ten is a proposal (**[A]**; **the lead decides the number**, Marco confirms). It is one constant, `open_cap_payments_off` in `private.booking_rules()`.
   **The cap is the only bound.** The browser calls `create_booking` directly with the user's token (Argus), so no Netlify function and no Blobs rate limit sits in front of it (an earlier draft of this spec said a Blobs limit of 10 creations an hour did; that was wrong). The cap bounds how many rows a user holds open at one time, **not how fast** they can create and cancel them: a create-and-cancel loop is not limited by it. Accepted at launch volume; if Argus wants a rate bound it needs a counter in the database (a later migration), not a function.
4. **While it is on (phase 5), nothing changes from 03 §5.3:** 30-minute release of unpaid holds, cap of 3 unpaid `requested` holds, and `accept_job` requires a secured payment (L-c) and, new in W4-2, re-runs the pro eligibility check including payout status (section 8, item 6). All of it switches together, with one statement, so go-live cannot leave a half state.
5. **Going live is a script, not a toggle** (section 7): in one transaction it closes every unpaid `requested` booking, then turns the flag on. A pre-flight query blocks it if any unpaid **open work** exists (an `accepted` job still ahead or inside its start window, or a started job). Finished or lapsed unpaid jobs are history and do not block it (F14).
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
| Cap of open bookings (`open_booking_limit`) | **10**, counting `requested` plus `accepted` with `scheduled_at > now()` (a secured one counts too) | **3**, counting unpaid `requested` (`payment_secured_at is null`) only |
| A booking with `payment_secured_at` set | Counts toward the 10 while it is `requested` or `accepted` ahead | Never released, never counted |
| `accept_job` | Works on an unpaid request (today's behavior) | Needs `payment_secured_at`, else `payment_required` (L-c); then `pro_block_reason(..., false)` must be null (payout status), else `pro_unavailable` (W4-2) |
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

**The built migration `20261210100300_booking_expiry.sql` is the source of truth; the SQL below is the first draft, updated for the cap and for W4-2.** The built file keeps the numbers in `private.booking_rules()` (`open_cap_payments_off` 10, `open_cap_payments_on` 3, `hold_minutes` 30) instead of the literals shown here, and ADR 0003 §5.2 holds the current `accept_job` (B8, the date check); the draft `accept_job` below shows only the W4-2 step in context.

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
  if v_pay then
    -- On: unpaid holds only.
    select count(*) into v_open from public.bookings b
     where b.customer_id = v_uid and b.status = 'requested' and b.payment_secured_at is null;
  else
    -- Off: waiting for a pro, or accepted and not started (a future date, so it is never a lifetime lock). Cap 10.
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

-- accept_job (finding L-c, and W4-2): with payments on, only a secured booking can be accepted, and only by a pro who
-- is still eligible (payout status included). With payments off, unchanged.
create or replace function public.accept_job(p_booking_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_role text; v_status text; v_secured timestamptz; v_b public.bookings; v_pay boolean;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select p.role into v_role from public.profiles p where p.id = v_uid;
  if v_role is distinct from 'pro' then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into v_b from public.bookings b where b.id = p_booking_id and b.pro_id = v_uid for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  v_status := v_b.status; v_secured := v_b.payment_secured_at;
  if v_status <> 'requested' then
    raise exception 'invalid_transition' using errcode = '55000', detail = v_status || ' -> accepted';
  end if;
  v_pay := public.payments_enabled();   -- (the built file reads the flag inline, as create_booking does)
  if v_secured is null and v_pay then raise exception 'payment_required'; end if;
  -- W4-2: payments on: the pro must still pass the trust rules, payout status included (assign checked it, but the
  -- account can lose payouts between assignment and accept). false = trust rules only, so hours, overlap and a pause
  -- do not block a pro who chose to accept. Same word as assign_pro, never the reason.
  if v_pay and public.pro_block_reason(v_uid, v_b.property_id, v_b.service, v_b.scheduled_at, v_b.id, false) is not null then
    raise exception 'pro_unavailable' using errcode = 'P0001';
  end if;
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

### 6.1 Who can change it, and what it changes: new file `supabase/tests/database/07_payments_flag.test.sql` (41 assertions in my draft; cases 22 to 26 are new and not yet run, and may sit in `09_provider_model.test.sql` beside `pro_block_reason` if Rowan prefers)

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
| 15 | **Off:** A holds 10 open bookings (a mix of `requested` and `accepted` with a future date); the 11th | the 11th is `open_booking_limit`. A started job, and an `accepted` job whose date has passed, are not counted (a 10th then succeeds) |
| 16 | **Off:** a pro accepts an unpaid request | `accepted` |
| 17 | Flip to on as owner; flip again to the same value | one `feature_flag_changes` row, then still one |
| 18 | **On:** `accept_job` on an unpaid request; on a secured one | `payment_required`; `accepted`; the refused one is unchanged |
| 19 | **On:** a request under 30 minutes old when the caller books | not released |
| 20 | **On:** a request over 30 minutes old (and one 6 days old) when the caller books | `expired`, `expire_stale_hold` events |
| 21 | **Missing row** (trigger disabled in the test, row deleted) | `payments_enabled()` returns `true` |
| 22 | **On (W4-2):** the assigned pro's `payout_status` is not `enabled`, the booking is secured, the pro calls `accept_job` | `pro_unavailable`, booking unchanged |
| 23 | **On (W4-2):** the same pro with `payout_status = 'enabled'`, but paused (`accepting_jobs = false`) or outside hours | `accepted` (`p_check_schedule = false` ignores both) |
| 24 | **On (W4-2):** the pro was deactivated after assignment (`active = false`), booking secured | `forbidden` (B8, before the booking lookup), unchanged |
| 25 | **Off (W4-2):** the same payout-disabled pro accepts | `accepted` (the payout rule is not applied while off) |
| 26 | **On:** order of the words for an unsecured booking and a payout-disabled pro | `payment_required` (it comes first and reveals nothing about the pro) |

The payments-on cap of 3 and the 30-minute release are proved by the existing `04_booking_limits.test.sql` once it turns the flag on (6.2).

### 6.2 Two edits to existing tests (they would fail otherwise; I ran both)

- `04_booking_limits.test.sql`: after `select plan(16);` add `update private.feature_flags set enabled = true where name = 'payments_enabled';` with the comment "these are the payments-on rules". The 16 assertions stay as they are.
- `06_keepalive_and_catch_all.test.sql`: the definer count `4` becomes `5` (add `payments_enabled` to the label), and the private-tables list becomes `array['booking_events', 'feature_flag_changes', 'feature_flags', 'role_changes']`. The `anon` list stays `['keepalive', 'quote_price']`; the "no function in `private` is executable by a client role, all pin `search_path`" assertion already covers `guard_feature_flag`.
- Tests 01 to 03 and 05 pass unchanged (05 accepts unpaid requests, which is correct with the flag off).

### 6.3 Go-live script: new file `supabase/tests/database/08_payments_go_live.test.sql` (8 assertions)

Runs the section 7 script as the owner and checks: the pre-flight returns 0; the two unpaid requests become `expired`; a secured request and a cancelled booking are untouched; two `go_live_expire` events; the flag is on; the flip is audited; `payments_enabled()` returns `true` for a signed-in user. **Keep the test copy of the block between `begin` and `commit` identical to section 7** (the one place the same SQL exists twice).
F14 adds cases (not yet run): the pre-flight returns **0** with an unpaid `completed` job, an unpaid `disputed` job and an unpaid `accepted` job dated three days ago in the fixture (history); it returns **1** for an unpaid `accepted` job dated tomorrow, **1** for an unpaid `accepted` job dated two hours ago (inside the start window), and **1** for an unpaid `in_progress` job; a secured `accepted` job never counts. Unpaid `requested` rows are not counted by the pre-flight: the script closes them.

## 7. Going live (the lead, after phase 5 is signed off)

**Do not run this before** every item is true: the webhook, `attach_payment`, `_lib/stripe-writes.ts` and `release_hold` are built, reviewed by Argus and Tessa, and passing; the live-mode Stripe values are set in the Production context only; the Supabase Pro upgrade and the legal and tax advice (README key decision 8) are done; section 8 item 4 (bookings more than 7 days ahead) is decided; **and W4-2 is done (Argus's gate for payments go-live):** the pro can change after a PaymentIntent exists, so ADR 0003 §8's design is built and signed off: separate charges and transfers (the PaymentIntent never names a pro), `checkStoredIntent` refuses an intent that carries a destination, the transfer goes only through a `VerifiedDestination` that proves the destination is the booking's current pro's Stripe account, and `accept_job` re-runs `pro_block_reason` (payout status) with payments on (section 8 item 6; test cases 22 to 26). Flipping the flag **earlier** brings the "Expired" bug back, because customers would still have no way to pay.

1. **Pre-flight.** Must return **0**. It counts **open work only** (F14): an unpaid `accepted` job whose date is ahead or within the last day (still inside its start window), and an unpaid `in_progress` job. If it is not 0, those jobs are accepted or started with no payment and need a manual decision by the lead (finish them off-platform and mark them, or cancel them); do not continue. Unpaid `completed` and `disputed` jobs, and lapsed `accepted` jobs, are history from the payments-off period (pros accept and complete unpaid jobs while it is off), so they never block go-live; the second query only lists them for the lead's records. Unpaid `requested` rows are not counted here: the script closes them. (Lloyd's F14 text said "requested/accepted"; `requested` is left out on purpose, because every open request would keep the count above 0 forever.)
2. **Run the script** (one transaction, in the SQL editor). Customers who had an unpaid request see it as expired and book again with payment; send them the EN/ES notice from the lead's channel (there is no email feature yet).
3. **Read it back:** `select name, enabled from private.feature_flags;` and `select * from private.feature_flag_changes order by id desc limit 1;`
4. **Smoke test in live mode** with a real small hold, per 07 phase 5 (book, hold, `payment_secured_at` set, a pro accepts, cancel to release).

```sql
-- 1. Pre-flight. Must return 0. Non-zero = open work with no payment (accepted and still ahead or inside the 4-hour
--    start window with a day of margin, or started). Completed, disputed and lapsed jobs are history, not counted.
select count(*) as unpaid_open_work from public.bookings
 where payment_secured_at is null
   and (status = 'in_progress' or (status = 'accepted' and scheduled_at > now() - interval '1 day'));

-- 1b. For the lead's records only (not a gate): unpaid jobs already finished or lapsed during the payments-off period.
select status, count(*) from public.bookings
 where payment_secured_at is null and status in ('completed', 'disputed', 'accepted')
   and not (status = 'accepted' and scheduled_at > now() - interval '1 day')
 group by status;

-- 2. The script (run it as one block). It re-checks the pre-flight after the lock, so a pro who accepts between step 1
--    and step 2 stops the script instead of slipping through.
begin;
lock table public.bookings in share row exclusive mode;
do $$ begin
  if exists (select 1 from public.bookings
              where payment_secured_at is null
                and (status = 'in_progress' or (status = 'accepted' and scheduled_at > now() - interval '1 day'))) then
    raise exception 'go_live_blocked_unpaid_open_work';
  end if;
end $$;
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
6. **The pro can change after the PaymentIntent exists (W4-2, Argus's go-live gate; design in [ADR 0003](../adr/0003-provider-model.md) §8).** The customer can replace the pro, a pro can decline or release, and the lead can assign, all after the customer's hold exists, and an "any pro" booking has no pro when the customer pays. Chosen: **option (1), separate charges and transfers.** The PaymentIntent is a platform charge that never names a pro (no `transfer_data`, no `on_behalf_of`, no `application_fee_amount`); on completion the function captures it and then transfers the pro's share to the Stripe account of the booking's **current** pro. Consequences for this spec:
   - `checkStoredIntent` (ADR 0002 §8.7) gains three checks for every action: `transfer_data`, `on_behalf_of` and `application_fee_amount` must all be null, otherwise `409 payment_mismatch`. So the cancel in item 2(a) and the release path use the same check, and an intent that somehow carries a destination is never touched.
   - The destination is verified **where it exists, at the transfer**: `checkTransferDestination(booking)` returns the only value `transferToPro` accepts, and requires that the account id equals the current pro's stored `stripe_account_id` and that Stripe reports the account payout-enabled (details and failure behaviour in the ADR).
   - `accept_job` with payments on re-runs `pro_block_reason(..., false)` after the `payment_required` check (section 5 draft, tests 22 to 26). With payments off it is unchanged.
   - A pro change needs no new hold, no second checkout and no change to the 30-minute and cap rules above; this spec's flag logic does not depend on which option was chosen, which is why the option could be settled without a new migration here. The phase 5 migration (Rowan) adds what the transfer needs (`stripe_transfer_id`, the amount paid to the pro, one write path) and the `released_intents` column of item 2.

## 9. Effects on other work (not changed by this file)

- **`bookings-create` (Vera, Nell; today a stub):** answers `201` with `status: "requested"` and `stripe: null` while the flag is off, and calls `public.payments_enabled()` (with the user's token) in phase 5 to decide whether to create the PaymentIntent. In phase 5 the intent is a platform charge with `metadata.booking_id` and `transfer_group`, **never** a `transfer_data`, `on_behalf_of` or `application_fee_amount` (item 6 of section 8). New error word to map in `_lib/http.ts`: `payment_required` (from `accept_job`) → `409`; `pro_unavailable` (now also from `accept_job` with payments on, W4-2) → `409`. `open_booking_limit` stays `409`.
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

> | D11 | 2026-12-10 | **Booking requests without payment until payments go live (finding: live requests showed "Expired").** One flag, `private.feature_flags.payments_enabled`, **off** by default and changed **only by the lead in the Supabase SQL editor** (no grant, no function, browser or console can change it; every change is audited in `private.feature_flag_changes`). **While off:** a request stays `requested` until a pro accepts it, the customer cancels it or its date passes; the 30-minute release of 03 §5.3 does not apply; the cap of open bookings (`requested` plus `accepted` with a future date) is **10** (proposed, **[A]**, the lead decides the number); `accept_job` does not need a payment. **While on (phase 5):** the 03 §5.3 rules apply unchanged (30-minute release, cap of 3 unpaid `requested`) and `accept_job` requires `payment_secured_at` (L-c) and re-runs the pro eligibility check including payout status (W4-2). Going live is the script in [booking-expiry.md](specs/booking-expiry.md) §7: it stops if any unpaid open work exists, closes every unpaid request and turns the flag on in one transaction, and only after phase 5 (including W4-2) is signed off. A missing flag row reads as **on**. Refines 03 §5.3; does not change D1 to D10. | **Pending lead approval** |

Consequences block, to follow "### D10: Launch settings":

> ### D11: Booking requests before payments
> - The flag table lives in `private` and no secret key is involved (D6). `public.payments_enabled()` is a `security definer` function executable by `authenticated` only; the 06 §13 `anon` exception list does not change. The definer count in the catch-all test becomes 5.
> - Until payments go live, a customer's request is not a payment hold, so it is never shown as "Expired" because of time. Requests that nobody accepts end only when their date passes.
> - The cap of 10 is a proposal; the lead may choose another number before the migration is applied (it is one constant, `open_cap_payments_off` in `private.booking_rules()`). It is the only bound on open bookings: the browser calls `create_booking` directly, so no function or Blobs limit sits in front of it, and it does not limit how fast a user can create and cancel.
> - Turning the flag on before phase 5 is signed off brings the "Expired" problem back. The go-live pre-flight and the section 7 checklist exist to prevent that.

## 11. Decisions and checks needed

| Who | What |
|---|---|
| **Lead** | Approve or change D11. Confirm the cap of 10 while off. Confirm that unpaid booking requests are wanted at launch (07 phase 1 task 3 says "unless Marco wants unpaid booking requests at launch"). |
| **Marco** | Confirm 30 minutes and 3 for payments-on, the 10 for payments-off, the "Not filled" wording, and what happens to a request nobody answers (there is no pro-assignment flow yet; the migration comment calls it deferred, so until then the lead assigns by SQL). |
| **Rowan** | Write the migration (section 5) and the tests (section 6); run `supabase db reset` and `supabase test db`. Add step 6b to `accept_job` (section 5 draft; ADR 0003 §5.2 holds the current body) and cases 22 to 26. Update the go-live script and test 08 for F14. In phase 5: the transfer columns and a narrow RPC that returns the booking's current pro's `stripe_account_id` to a function (see ADR 0003 §8). |
| **Argus** | Review the flag as a money-rule control (who can change it, the audit, "missing row = on"), the new `anon`-free reader, and that `supabase/**` stays on the console deny list so no proposal can flip the flag by migration. **Sign off W4-2** (ADR 0003 §8: option (1), the `checkStoredIntent` additions, `checkTransferDestination`, the `accept_job` re-check) as the go-live gate, and decide whether the create-and-cancel rate needs a database counter (section 1, item 3). |
| **Tessa** | Review the tests; add the go-live script test (with the F14 cases); confirm the `04` and `06` edits; run the changed cap and W4-2 cases (they were not run). |
| **Nell, Vera** | `payment_required` → `409` in `_lib/http.ts`; `bookings-create` stub returns `stripe: null` while off. |
| **Piper, Wren** | The off-mode booking UI and the strings above. |
| **agent-builder** | Add the flag to `knowledge/payments-engineer/` and the `stripe-connect-payments` skill after D11 is approved. |
