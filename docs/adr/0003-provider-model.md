# ADR 0003: The provider model for this release: the customer picks a free pro, the lead assigns the rest

- **Status:** **Accepted** by the project lead (Maria) on **2026-12-10**, option (c), as decision **D12** in [decisions.md](../decisions.md), together with D11 (cap of 10 open requests while payments are off, 3 unpaid `requested` while on). It settles open item **M2** in [marketplace-providers.md](../specs/marketplace-providers.md) §10 differently from that spec's recommendation, so it is a product decision as well as a design one. It does not change D1 to D10.
- **Date:** 2026-12-10 (proposed and accepted)
- **Author:** software-architect (Lloyd)
- **Inputs:** [marketplace-providers.md](../specs/marketplace-providers.md) (Marco), [booking-expiry.md](../specs/booking-expiry.md) (Penny, draft D11), [06-security.md](../06-security.md) §13 and §19 (Argus: T5, T6, T7, R1 to R12, U1 to U8, E1 to E6, B8, B10), [03-architecture.md](../03-architecture.md) §2 and §5.3, migrations `20261210100000` to `20261210100200`, the pgTAP files `01` to `06`.
- **Depends on:** D11 (accepted 2026-12-10) and its migration (`private.feature_flags`, `public.payments_enabled()`, Penny's `accept_job`). Argus's gate 19.5 (assignment does not ship before D11 is decided) is met.
- **Reviewers needed:** Argus (sign-off: T6, R5 to R9, U1), Marco (product), Penny (payments fit), Rowan (SQL), Tessa (tests).
- **Built as:** `supabase/migrations/20261210100400_provider_model.sql` (Rowan), reviewed against this ADR on 2026-12-10 (Wave 4). Accepted deviations, findings, the error-word map and the down path are in §12.

## 1. Context

- Today a booking never gets a pro: `accept_job` and `start_job` require `pro_id` to be set already, and nothing sets it. Nobody can become a pro either.
- **Marco** recommends an **open pool**: every eligible pro sees a board of open jobs, and the first to tap `claim_job` gets the job. His reasons are fill rate with few pros and a small build. His board only lists jobs whose payment is secured.
- **Argus** rates that as **finding T6, High**: any approved pro could claim jobs to collect customers' addresses, then lockbox codes inside the window, and release them again. His requirement **R5** is that the customer chooses the pro, never the pro. He also asks for B8 checks (R6), notes only through `get_job_access` inside the job window with an audit row (R7, R8), `pros.public_name` (T5, U1, U2), no `anon` access to availability, and a matching RPC that answers yes or no for one slot (T7, R9).
- **Payments are not built** (phase 5). While D11's `payments_enabled` flag is off, `payment_secured_at` is always null. Marco's rule "the board shows only secured-payment jobs" therefore cannot hold at launch. Either the board is empty, or it shows every unpaid request from any signed-in account to every pro.
- **Penny's R1:** a destination charge needs the pro's connected account when the hold is created, so a pro known at booking time fits payments best.
- Constraints: Netlify Free plus Supabase Free, **no other servers** (D1), **no secret key** (D6), roles only by the lead's SQL (D7), RLS on every table, integer cents, EN and ES. Launch supply is **10 to 25 pros** [A, Marco M4].

## 2. Options and scores

| Option | What it is |
|---|---|
| **(a) Open pool** | Marco's S6/S7: a job board, `claim_job` = accept, first eligible pro wins. |
| **(b) Customer picks at booking** | The customer must choose one pro. If that pro declines or never answers, the request fails or the customer must start over. |
| **(c) Hybrid** | The customer picks from a list of pros who are **free at that slot** (a yes/no answer per pro, no schedules). They may also choose **"Any available pro"**. An unpicked or declined request waits unassigned. The customer can pick again, or **the lead assigns** a pro by SQL. |

Scores from 1 (bad) to 5 (good), for this release with 10 to 25 pros:

| Criterion | (a) Open pool | (b) Customer picks | (c) Hybrid |
|---|---|---|---|
| **Fill rate** | 4. Best in theory, but the board is pull-only (no push, Marco R2), and pros who are not in the app see nothing. | 2. One pro, one answer. A decline or silence ends the request. | 4. The customer only sees pros who are free and fit, so acceptance is likely. Declines bounce back. The lead covers "any pro" and stuck requests, which is realistic at launch volume. |
| **Address and lockbox leakage** | 1. Any approved pro can claim, read the address, release, and repeat (T6 High). Notes are windowed, but addresses are not. | 5. Only the pro the customer chose sees the address, and only after accepting. | 5. Same as (b). The lead's assignment is also a human choice. No pro can pull a job to themself. |
| **Build size in one release** | 3. Needs the eligibility function, board RPC and `claim_job`, plus the anti-harvest controls Argus would still require (claim and release limits, late-release flags, its own review). The payment gate is also unusable. | 4. Assignment, matching RPC, accept and decline. | 4. Same as (b). "Unassigned" is already the default state, so the fallback costs one runbook query, not code. |
| **Fit with payments later** | 2. Destination unknown at hold time (Marco R1). Needs separate charges and transfers or a re-hold at claim. | 5. Destination known at hold. | 4. Known for picked pros. Changes when a pro declines before the job starts, or for "any pro". Penny chooses a charge shape that tolerates a pro change before capture (§8). |
| **Works while payments are off** | 2. The secured-only gate cannot hold, so either an empty board or unpaid spam to pros. | 5 | 5 |
| **Total (of 25)** | **12** | **20** | **22** |

## 3. Decision

**We will use option (c), the hybrid** (approved by the lead on 2026-12-10, D12):

1. **The customer chooses.** At `/book/` the customer sees the pros that `list_available_pros` returns for their own property, service and time. They pick one, or choose "Any available pro". The page calls the existing `create_booking` unchanged, then the new `assign_pro` if a pro was picked. **No pro can assign themself to a job.** There is no board and no `claim_job`. A future open pool would need its own ADR and Argus's review (T6).
2. **The assigned pro answers.** Before accepting, the pro sees the job without the address (`my_jobs`). They then call `accept_job` or `release_job` (decline). The address, and then the access notes inside the window, come only from `get_job_access` (R7, R8).
3. **Unassigned requests are a normal state, not an error.** This covers "Any available pro", a decline, a release, a pick that was no longer free, and an unanswered request the customer moved away from. The customer can pick again with `assign_pro`, or send a pending (not yet accepted) request back to the queue with `unassign_pro` ("Any available pro", §5.1). **The lead assigns by SQL** using the runbook in §6.3. A trigger applies the same trust checks to the lead's `update` as to the RPC.
4. **One eligibility function** (`public.pro_block_reason`) is used by the list, the assignment, the trigger and the lead. What is shown and what is allowed cannot drift (Marco's point).
5. **Becoming a pro stays manual under D7.** The user applies, then the lead vets, sets the role and creates the `pros` row by SQL. Only after the background check passes does the lead set `active` (§6).

### 3.1 Flow

```mermaid
sequenceDiagram
  participant C as Customer (browser, own token)
  participant DB as Postgres (RLS + RPCs)
  participant P as Pro (browser, own token)
  participant L as Lead (SQL editor)
  C->>DB: rpc list_available_pros(property, service, time)
  DB-->>C: up to 20 pros free and eligible (public fields only)
  C->>DB: rpc create_booking(...)  (unchanged)
  DB-->>C: booking_id, amounts
  alt picked a pro
    C->>DB: rpc assign_pro(booking_id, pro_id)
    DB->>DB: lock booking, lock pro, pro_block_reason(...) is null, trigger re-checks trust rules, audit
  else "Any available pro" or assign failed
    Note over C,DB: booking stays requested with pro_id null
    L->>DB: update bookings set pro_id = X (trigger checks + audits)
  end
  P->>DB: rpc my_jobs()  (zip, size, time, earnings; no address)
  alt accepts
    P->>DB: rpc accept_job(booking_id)  (B8, D11 payment rule)
    P->>DB: rpc get_job_access(booking_id)  (address; notes only in window; audit)
    P->>DB: rpc start_job / complete_job
  else declines or later releases
    P->>DB: rpc release_job(booking_id)  -> pro_id null, requested
    C->>DB: rpc assign_pro(...) again, or the lead assigns
  end
```

### 3.2 Assignment states (no new status values)

| `status` | `pro_id` | Meaning | Customer sees | Pro sees |
|---|---|---|---|---|
| `requested` | null | Waiting for a pro to be chosen | "Choose a pro" or "We are finding your pro" | nothing |
| `requested` | set | Waiting for that pro to accept | "Waiting for Ana R. to accept" plus "Choose another pro" | New request: no address |
| `accepted` | set | Pro committed | Pro card | Address. Notes inside the window |
| `in_progress`, `completed` | set | Unchanged from today | unchanged | `get_job_access` until done or the window ends |
| `cancelled`, `expired` | any | Unchanged (D11: an unpaid request expires when its date passes, assigned or not) | unchanged | listed as ended, no access |

New column `bookings.pro_assigned_at` (set by the trigger) gives "waiting since".

## 4. Data model (one additive migration)

**File:** `supabase/migrations/<timestamp after D11's payments_flag>_provider_model.sql`. Never an edit of an applied migration. Everything below is additive, except one **column-grant revoke** (`hourly_floor_cents` loses its public select) and the `create or replace` of three functions with **unchanged signatures** (`handle_new_user`, `accept_job`, `start_job`). The tested down path is §12.4.

Roles used below: **anon** = signed out. **customer** = any `authenticated` caller acting on their own properties and bookings (any role, pros included). **pro** = `authenticated` with `profiles.role = 'pro'`, acting on their own rows. **super_admin** gets **no extra grant, policy or RPC** in the database; `super_admin` is a console role. **The lead** acts as the database owner in the dashboard SQL editor, which is not an API role.

### 4.1 `public.service_areas` (new, reference data)

```sql
create table public.service_areas (
  zip        text primary key check (zip ~ '^[0-9]{5}$'),
  county     text not null check (county in ('miami_dade', 'broward', 'palm_beach')),
  city       text not null check (char_length(city) between 1 and 60),
  created_at timestamptz not null default now()
);
alter table public.service_areas enable row level security;
revoke all on public.service_areas from anon, authenticated;
grant select on public.service_areas to anon, authenticated;
create policy "service_areas: everyone reads" on public.service_areas for select to anon, authenticated using (true);
```
Rowan seeds it in the same migration from a cited public source, with the file name and date in a comment (Marco suggests the Census ZCTA-to-county relationship file, Marco R7). Every ZIP used by existing test fixtures (33101, 33301, ...) must be in the seed, or the fixtures change.

| Role | select | insert / update / delete |
|---|---|---|
| anon, customer, pro | all rows | none (migration only) |

### 4.2 `public.pros` (changed)

```sql
alter table public.pros
  add column public_name      text check (char_length(public_name) between 1 and 40),
  add column languages        text[] not null default '{}'
    check (cardinality(languages) <= 5 and languages <@ array['en','es','ht','pt','fr']),   -- [A] Marco confirms the list
  add column years_experience smallint check (years_experience between 0 and 60),
  add column reviews_count    int not null default 0 check (reviews_count >= 0),
  add column jobs_completed   int not null default 0 check (jobs_completed >= 0),
  add column accepting_jobs   boolean not null default true,
  add constraint pros_active_needs_passed_check check (not active or background_check_status = 'passed');   -- R3

revoke select on public.pros from anon, authenticated;                    -- drops hourly_floor_cents from public
grant select (id, public_name, bio, service_zips, rating, reviews_count, jobs_completed,
              languages, years_experience, active) on public.pros to anon, authenticated;
grant update (public_name, bio, service_zips, languages, years_experience, accepting_jobs)
  on public.pros to authenticated;                                         -- existing grant was (bio, service_zips)

create policy "pros: a customer reads the pro on their own booking" on public.pros
  for select to authenticated using (exists (
    select 1 from public.bookings b where b.pro_id = pros.id and b.customer_id = (select auth.uid())));
```
- The existing policies stay: "public reads active pros", "a pro reads own row" and "a pro updates own row".
- `public_name` is the only public name (U2). Never `profiles.display_name`, and `profiles` stays closed to `anon`.
- **Trigger** `private.check_pro_zips()` (trigger-only, `security definer`, `set search_path = ''`): `before insert or update of service_zips on public.pros`. Every element must exist in `public.service_areas`, else `invalid_input` (`22023`, detail `service_zips`).
- `hourly_floor_cents` stays in the table, unused and unreadable by clients (Marco §5). Dropping it later is a two-step change.
- Private to the pro and to the definer RPCs: `accepting_jobs`, `background_check_status`, `payout_status`, `stripe_account_id`, `stripe_synced_at`, `created_at`. A pro reads their own values through `my_pro_status()` (§5.1), because a column grant cannot be limited to one's own row.

| Role | select | update | insert / delete |
|---|---|---|---|
| anon | public columns, active rows | none | none |
| customer | public columns: active rows, plus the pro on their own booking even if inactive | none | none |
| pro | public columns of own row (active or not) | `public_name, bio, service_zips, languages, years_experience, accepting_jobs` of own row | none (the lead inserts, R2) |
| trust columns | no client grant: `rating`, `reviews_count`, `jobs_completed`, `active`, `background_check_status`, `payout_status`, `stripe_*`, `hourly_floor_cents` | | |

### 4.3 `public.pro_services` (new; Argus U1's table instead of Marco's `text[]`, for referential integrity)

```sql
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
create policy "pro_services: public reads active pros" on public.pro_services for select to anon, authenticated
  using (exists (select 1 from public.pros p where p.id = pro_id and p.active));
create policy "pro_services: a pro reads own" on public.pro_services for select to authenticated
  using (pro_id = (select auth.uid()));
create policy "pro_services: a pro adds own" on public.pro_services for insert to authenticated
  with check (pro_id = (select auth.uid())
    and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.role = 'pro')
    and exists (select 1 from public.service_prices s where s.code = service and s.kind = 'service' and s.active));
create policy "pro_services: a pro removes own" on public.pro_services for delete to authenticated
  using (pro_id = (select auth.uid()));
```
No update grant: to change services, a pro deletes a row and inserts another.

### 4.4 `public.pro_availability` (new; private, T7)

```sql
create table public.pro_availability (
  id         uuid primary key default gen_random_uuid(),
  pro_id     uuid not null default auth.uid() references public.pros (id) on delete cascade,
  weekday    smallint not null check (weekday between 1 and 7),            -- ISO, 1 = Monday, America/New_York
  start_min  smallint not null check (start_min between 0 and 1439),       -- local wall-clock minutes
  end_min    smallint not null check (end_min between 1 and 1440),
  created_at timestamptz not null default now(),
  check (end_min > start_min)
);
create index pro_availability_pro_weekday_idx on public.pro_availability (pro_id, weekday);
alter table public.pro_availability enable row level security;
revoke all on public.pro_availability from anon, authenticated;            -- anon: nothing, ever
grant select, delete on public.pro_availability to authenticated;
grant insert (weekday, start_min, end_min), update (weekday, start_min, end_min) on public.pro_availability to authenticated;
create policy "pro_availability: a pro reads own"   on public.pro_availability for select to authenticated using (pro_id = (select auth.uid()));
create policy "pro_availability: a pro adds own"    on public.pro_availability for insert to authenticated
  with check (pro_id = (select auth.uid()) and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.role = 'pro'));
create policy "pro_availability: a pro edits own"   on public.pro_availability for update to authenticated
  using (pro_id = (select auth.uid())) with check (pro_id = (select auth.uid()));
create policy "pro_availability: a pro removes own" on public.pro_availability for delete to authenticated using (pro_id = (select auth.uid()));
```
- **Trigger** `private.check_pro_availability()` (trigger-only, `security definer`, `set search_path = ''`): `before insert or update on public.pro_availability`. It locks the owner's `public.pros` row (`for update`) to serialize one pro's writes. It refuses a 22nd window (`invalid_input`, detail `availability_limit`) and a window that overlaps another of the same pro on the same weekday (`invalid_input`, detail `availability_overlap`). This avoids adding the `btree_gist` extension.
- Nobody else reads these rows: not customers, other pros, `anon` or `super_admin`. Matching reads them only inside `pro_block_reason` (T7, R9).

### 4.5 `public.pro_applications` (new; R1, R4)

```sql
create table public.pro_applications (
  id                 uuid primary key default gen_random_uuid(),
  applicant_id       uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  legal_name         text not null check (char_length(legal_name) between 2 and 120),
  phone              text not null check (phone ~ '^\+1[2-9][0-9]{9}$'),              -- E.164, US
  service_zips       text[] not null check (cardinality(service_zips) between 1 and 50),
  services           text[] not null check (cardinality(services) between 1 and 10),
  languages          text[] not null default '{}' check (cardinality(languages) <= 5 and languages <@ array['en','es','ht','pt','fr']),
  years_experience   smallint check (years_experience between 0 and 60),
  bio                text check (char_length(bio) <= 500),
  has_own_supplies   boolean not null,
  consents_to_check  boolean not null check (consents_to_check),        -- "I can show ID and pass a background check"
  contractor_ack     boolean not null check (contractor_ack),           -- independent contractor acknowledgement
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
create policy "pro_applications: read own" on public.pro_applications for select to authenticated
  using (applicant_id = (select auth.uid()));
create policy "pro_applications: a user applies" on public.pro_applications for insert to authenticated
  with check (applicant_id = (select auth.uid())
    and exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.role = 'user'));
    -- the 30-day re-apply wait is a trigger (below), not a clause here
create policy "pro_applications: withdraw own submitted" on public.pro_applications for delete to authenticated
  using (applicant_id = (select auth.uid()) and status = 'submitted');
```
- **Re-apply wait (accepted deviation, §12.1):** a trigger, `private.check_pro_application()` (trigger-only, `security definer`, `set search_path = ''`), `before insert on public.pro_applications`, refuses an applicant with a `rejected` row reviewed less than `provider_rules().reapply_days` (30) days ago: `reapply_too_soon` (`P0001`). A policy clause could not read the number from `private`, and the trigger gives the client a word it can show ("You can apply again on {date}") instead of a bare RLS refusal.
- There is no update grant at all, so `status`, `reviewed_at` and `applicant_id` cannot be set by a client.
- The form collects no SSN, date of birth, ID image, bank details or home address (R4). The phone is personal data: it is never copied to `pros`, never public and never returned to a customer.
- Element formats of `service_zips` and `services` are not checked here. The lead copies them into `pros` and `pro_services`, where the zip trigger and the foreign key check them.

| Role | select | insert | update | delete |
|---|---|---|---|---|
| anon | none | none | none | none |
| user (role `user`) | own rows | own row, form columns only, one open at a time, 30 days after a rejection | none | own `submitted` row (withdraw) |
| pro, host, super_admin | own rows | refused by the policy (role must be `user`) | none | own `submitted` row |

### 4.6 `public.bookings` (changed)

```sql
alter table public.bookings add column pro_assigned_at timestamptz;   -- set only by the trigger below
alter table public.bookings add column pro_declined_at timestamptz;   -- set by release_job, cleared by the trigger on assign (§12.1)
create index bookings_pro_open_idx on public.bookings (pro_id, scheduled_at)
  where pro_id is not null and status in ('requested', 'accepted', 'in_progress');
```
- Grants and policies are unchanged: select for the parties, no client write. The customer reads both new columns through the existing grant.
- `pro_declined_at` (accepted addition, §12.1): `release_job` sets it to `now()` in the same update that clears `pro_id`; the trigger clears it whenever a pro is assigned (by `assign_pro` or the lead). It lets `/bookings/` tell "your pro can't make it, choose another" from "any available pro" after a refresh, without saying which pro. A lead unassign does not set it.
- **Trigger** `private.check_booking_pro()` (trigger-only, `security definer`, `set search_path = ''`): `before update of pro_id on public.bookings`. It runs only on update, because no path inserts a booking with a pro and the existing test fixtures insert rows with `pro_id` set as the owner. It runs for every writer, the definer RPCs and the lead's SQL alike. In order:
  1. If `new.pro_id is not distinct from old.pro_id`: return `new`.
  2. **Unassign** (`new.pro_id is null`): requires `old.status in ('requested','accepted')` and `new.status = 'requested'`, else `invalid_transition` (`55000`). Sets `new.pro_assigned_at := null`.
  3. **Assign or replace** (`new.pro_id` not null): requires `old.status = 'requested'` and `new.status = 'requested'`, else `invalid_transition`. Then `public.pro_block_reason(new.pro_id, new.property_id, new.service, new.scheduled_at, new.id, false)` must be null, else `pro_unavailable` (`P0001`, **no detail**). The `false` means trust rules only: the lead may override hours, overlap and pause after talking to the pro. Sets `new.pro_assigned_at := now()`.
  4. If `auth.uid() is null` (the lead's SQL editor): insert `private.booking_events` with action `lead_assign_pro` or `lead_unassign_pro` and actor null. The RPCs write their own audit rows, so nothing is written twice.

### 4.7 `private.handle_new_user()` (B10)

`create or replace` with the same body except the name line. It reads, in this order, `display_name`, then `full_name`, then `name`:
```sql
nullif(left(coalesce(new.raw_user_meta_data ->> 'display_name', new.raw_user_meta_data ->> 'full_name',
                     new.raw_user_meta_data ->> 'name', ''), 80), '')
```
The role is still never read from metadata. Re-run `revoke all ... from public, anon, authenticated` after the replace. `display_name` stays private: it is not the public pro name (U2, B10).

## 5. RPCs

All of these are in `public`, use `set search_path = ''` and schema-qualified names, and follow 06 §13. Each does `revoke all on function ... from public, anon, authenticated`. Every `security definer` function below is then granted `execute` to `authenticated` only. **The named `anon` list does not grow** (`keepalive`, `quote_price`; `apply_stripe_event` in phase 5) (R10, U3). Error words are the existing set (`not_authenticated` 28000, `forbidden` 42501, `not_found` P0002, `invalid_input` 22023, `invalid_transition` 55000, `payment_required` from D11) plus five new ones, all `P0001`: **`pro_unavailable`**, **`outside_job_window`**, **`reapply_too_soon`** (§4.5), **`rate_limited`** (`list_available_pros`, `assign_pro` and `unassign_pro`, W4-1) and **`assignment_limit`** (`assign_pro`, W4-4). Clients map the word in the error `message` (and `details` for `invalid_input`), never the HTTP status or SQLSTATE alone (§12.3). **Exception, `assign_pro` and `unassign_pro` (W4-1):** they return their business refusals as the function's **text result** (HTTP 200), not as an error, so the rate-limit increment commits; only `not_authenticated`, `rate_limited` and a missing grant (`42501`) are raised. Clients check the returned word first. "B8" below means: `profiles.role = 'pro'` and the caller's `pros` row exists with `active` and `background_check_status = 'passed'`. The flag lookup always reads `private.feature_flags` directly with "missing row = on". Never call `public.payments_enabled()` from inside these functions: it raises when `auth.uid()` is null, which would break the lead's path through the trigger.

### 5.1 New

**`public.pro_block_reason(p_pro_id uuid, p_property_id uuid, p_service text, p_scheduled_at timestamptz, p_booking_id uuid, p_check_schedule boolean) returns text`**: `security invoker`, `stable`, **no `execute` for any client role**. Only definer RPCs (running as the owner), the trigger and the lead call it. It returns null when the pro may take the job, else the first failing reason word. This is the single eligibility rule:

```sql
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_pro   public.pros;
  v_prop  public.properties;
  v_local timestamp := p_scheduled_at at time zone 'America/New_York';     -- wall clock, DST-safe
  v_dow   int := extract(isodow from v_local)::int;
  v_min   int := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;
  v_len   constant int := 180;                                                -- planned job length, minutes [A, Marco]
begin
  if (select p.role from public.profiles p where p.id = p_pro_id) is distinct from 'pro' then return 'not_pro'; end if;
  select * into v_pro from public.pros p where p.id = p_pro_id;
  if not found or not v_pro.active or v_pro.background_check_status <> 'passed' then return 'inactive'; end if;   -- B8
  if coalesce((select f.enabled from private.feature_flags f where f.name = 'payments_enabled'), true)
     and v_pro.payout_status <> 'enabled' then return 'payout'; end if;                                          -- D11
  select * into v_prop from public.properties pr where pr.id = p_property_id;
  if not found then return 'property'; end if;
  if p_pro_id = v_prop.owner_id
     or exists (select 1 from public.bookings b where b.id = p_booking_id and b.customer_id = p_pro_id) then
    return 'own_property'; end if;
  if not exists (select 1 from public.pro_services s where s.pro_id = p_pro_id and s.service = p_service) then return 'service'; end if;
  if v_prop.zip is null or not (v_prop.zip = any (v_pro.service_zips)) then return 'zip'; end if;
  if not p_check_schedule then return null; end if;                                                         -- trust rules end here
  if not v_pro.accepting_jobs then return 'paused'; end if;
  if not exists (select 1 from public.pro_availability a where a.pro_id = p_pro_id and a.weekday = v_dow
                  and a.start_min <= v_min and v_min + v_len <= a.end_min) then return 'hours'; end if;
  if exists (select 1 from public.bookings b where b.pro_id = p_pro_id and b.id is distinct from p_booking_id
              and b.status in ('requested', 'accepted', 'in_progress')
              and tstzrange(b.scheduled_at, b.scheduled_at + make_interval(mins => v_len))
               && tstzrange(p_scheduled_at, p_scheduled_at + make_interval(mins => v_len))) then return 'overlap'; end if;
  return null;
end $$;
```
A pending (`requested`, assigned) job counts as busy, so one pro cannot be double-booked by two customers. The zip check also means "zip served", because `service_zips` only holds `service_areas` zips.

**`public.list_available_pros(p_property_id uuid, p_service text, p_scheduled_at timestamptz)`**
`returns table (pro_id uuid, public_name text, rating numeric, reviews_count int, jobs_completed int, languages text[], years_experience smallint)`. Definer.
1. `auth.uid()` null → `not_authenticated`.
2. Any argument null; `p_scheduled_at <= now()` or more than 1 year ahead; or not on a 15-minute step (`extract(minute) % 15 <> 0` or seconds not 0) → `invalid_input`. The step limits slot-probing (T7) [A: Piper's time picker uses 15-minute steps].
3. The property exists and `owner_id = auth.uid()`, else `not_found`. Any role may book, pros included.
4. `p_service` is an active `kind = 'service'` row, else `invalid_input`.
5. Return pros where `public.pro_block_reason(p.id, p_property_id, p_service, p_scheduled_at, null, true) is null`. Order by `reviews_count >= 3` desc, `rating` desc, `jobs_completed` desc, `public_name`. `limit 20`. Only these seven public columns; never hours, windows, other bookings or the reason word.

**`public.assign_pro(p_booking_id uuid, p_pro_id uuid) returns text`**: definer. R5.

**Contract (W4-1, built in `20261210100400`):** the result is `'assigned'` or one refusal word **returned as data**: `invalid_input`, `not_found`, `invalid_transition`, `pro_unavailable`, `assignment_limit`. Steps 2 to 10 run in a `BEGIN ... EXCEPTION` sub-block that turns exactly those words into the return value and re-raises anything else; the sub-block's writes roll back, so nothing is written when a word is returned. Only `not_authenticated` (`28000`, step 1), `rate_limited` (`P0001`, the counter hit right after step 1, outside the sub-block) and `42501` (no execute grant, e.g. `anon`) are **raised**. Reason: Postgres has no autonomous transaction, so a raised refusal would roll back its own counter increment and failed probes would cost no budget.
1. `auth.uid()` null → `not_authenticated`.
2. Either argument null → `invalid_input`.
3. `select ... from public.bookings where id = p_booking_id and customer_id = auth.uid() for update`. Not found → `not_found` (missing or not yours, one answer).
4. `status <> 'requested'` or `scheduled_at <= now()` → `invalid_transition`. A reassign after accept is refused here.
5. `p_pro_id = pro_id` already → return `'assigned'` (idempotent, no audit).
6. A `private.booking_events` row exists for this booking with this pro as actor and action in (`decline_job`, `release_job`, `release_job_late`) → `pro_unavailable`. A pro who handed a job back is not re-assigned to it by the customer; the lead still can.
7. `perform 1 from public.pros where id = p_pro_id for update`. This serializes assignments to one pro, so two customers cannot both pass the overlap check. Lock order is always booking then pro.
8. `public.pro_block_reason(p_pro_id, property_id, service, scheduled_at, p_booking_id, true)` not null → `pro_unavailable`, the same word for every reason (it must not reveal whether the pro is busy, paused or inactive).
9. `update public.bookings set pro_id = p_pro_id where id = p_booking_id`. The trigger re-checks trust rules and sets `pro_assigned_at`.
10. Audit `assign_pro` (or `reassign_pro` when a pending pro was replaced), `requested → requested`. Return `'assigned'`.

**Limits added in Rowan's final round (built in `20261210100400`; words in §12.3):** right after the `auth.uid()` check, `list_available_pros`, `assign_pro` and `unassign_pro` call `private.rate_limit_hit(auth.uid())`, one shared budget of **60 calls an hour and 300 a UTC day** per user (`private.rate_counters`, numbers in `provider_rules()`; W4-1) → **`rate_limited`** (raised). In `assign_pro` and `unassign_pro` the call sits outside the refusal sub-block, so a refused call still counts; `list_available_pros` still raises its refusals (it returns a table), so those roll its increment back and stay free (they reveal nothing about the roster). In `assign_pro`, after step 6 and before step 7, a booking that already has **5** customer `assign_pro`/`reassign_pro` events → **`assignment_limit`** (returned; `provider_rules().max_assignments`; W4-4; the lead's assignments and `unassign_pro` do not count).

The customer may **replace a pending pro before acceptance**. That pro saw only the zip, so nothing leaks. This is a deliberate widening of R5's wording ("requested **and unassigned**"), and Argus must confirm it (§10).

**`public.unassign_pro(p_booking_id uuid) returns text`**: definer. The customer sends a still-pending booking back to the lead's queue ("Any available pro" in the choose-a-pro sheet). Same contract shape as `assign_pro`: the result is `'unassigned'` or a refusal word **returned as data** (`invalid_input`, `not_found`, `invalid_transition`); only `not_authenticated`, `rate_limited` and `42501` are raised.
1. `auth.uid()` null → `not_authenticated` (raised).
2. `private.rate_limit_hit(auth.uid())`: the **same shared budget** as `list_available_pros` and `assign_pro`, outside the sub-block, so a refusal still counts → `rate_limited` (raised).
3. `p_booking_id` null → `invalid_input`.
4. `select ... from public.bookings where id = p_booking_id and customer_id = auth.uid() for update`. Not found → `not_found` (missing, someone else's, or the caller is the pro: one answer).
5. `status <> 'requested'` → `invalid_transition`. The customer cannot take a job back from a pro who accepted it (cancel is the path then).
6. `pro_id` already null → return `'unassigned'` (idempotent: no write, no audit).
7. `update public.bookings set pro_id = null`. The trigger clears `pro_assigned_at`; `pro_declined_at` is left alone (this is not a decline). The RPC sets the one-shot `cleanconnect.rpc_audited` flag so the trigger does not write a second row.
8. Audit `unassign_pro`, `requested → requested`, actor = the caller. Return `'unassigned'`.

`unassign_pro` does **not** count toward the 5 customer assignments (`max_assignments` counts only `assign_pro` and `reassign_pro`), so "Any available pro" is always possible; the rate budget bounds how often it can be called. Unlike `assign_pro` it has no `scheduled_at <= now()` check: a pending request whose date passed can still be unassigned (it expires lazily under D11 either way).

**`public.my_jobs() returns table (booking_id uuid, status text, service text, addons text[], scheduled_at timestamptz, zip text, county text, beds int, baths numeric, property_kind text, earnings_cents int, pro_assigned_at timestamptz)`**: definer. R11.
1. `auth.uid()` null → `not_authenticated`.
2. Role `pro`, else `forbidden`. B8 is not required: an inactive pro still sees their list.
3. Return the caller's bookings (`pro_id = auth.uid()`), any status, with `scheduled_at` between 30 days ago and 1 year ahead. Order by `scheduled_at`, `limit 100`. `earnings_cents = price_cents - commission_cents`. **Never** `address_line`, `access_notes`, the customer's id or name, `property_id`, `stripe_payment_intent` or the fees.

**`public.get_job_access(p_booking_id uuid) returns table (address_line text, zip text, customer_name text, scheduled_at timestamptz, access_notes text)`**: definer, `volatile` (it writes the audit row). R7, R8.
1. `auth.uid()` null → `not_authenticated`.
2. B8, else `forbidden`.
3. Booking with `id = p_booking_id`, `pro_id = auth.uid()`, `status in ('accepted','in_progress')` and `now() <= scheduled_at + interval '24 hours'`. Otherwise `not_found`, which covers another pro, the customer, a `user`, a requested, cancelled, completed or expired booking, and a stale one.
4. `access_notes` is returned only when `now() between scheduled_at - interval '2 hours' and scheduled_at + interval '12 hours'`; otherwise null. Status `completed` and `cancelled` already ended at step 3. [A: Marco and Wren confirm 2 h and 12 h; Marco proposed 24 h before, and Argus's stricter 2 h is used.]
5. `customer_name` = the customer's `profiles.display_name`, which may be null. It is the name the customer chose to be greeted by (Marco §5: first name after accept).
6. If notes were returned: audit `read_access_notes` (actor, booking, `from_status = to_status = status`).
7. Return one row.

**`public.complete_job(p_booking_id uuid) returns text`**: definer. R6.
1. `auth.uid()` null → `not_authenticated`.
2. B8 → `forbidden`.
3. Lock the booking where `pro_id = auth.uid()`, else `not_found`.
4. `status <> 'in_progress'` → `invalid_transition`.
5. Set `status = 'completed'`. Run `update public.pros set jobs_completed = jobs_completed + 1 where id = auth.uid()`.
6. Audit `complete_job`. Return `'completed'`.

It never calls or prepares Stripe. Capture is Penny's phase 5 rule (E4).

**`public.release_job(p_booking_id uuid) returns text`**: definer. Decline (from `requested`) and release (from `accepted`).
1. `auth.uid()` null → `not_authenticated`.
2. Role `pro` → else `forbidden`. B8 is not required: an inactive pro can always hand work back.
3. Lock the booking where `pro_id = auth.uid()`, else `not_found`.
4. `status not in ('requested','accepted')` → `invalid_transition`. Once started, a job cannot be released; the pro contacts support.
5. `update ... set pro_id = null, status = 'requested'`. The trigger clears `pro_assigned_at`.
6. Audit `decline_job` (from `requested`), or `release_job`, or `release_job_late` when accepted and `scheduled_at < now() + interval '24 hours'` (Marco S10). Return `'released'`.

**`public.my_pro_status() returns table (role text, application_status text, active boolean, background_check_status text, payout_status text, accepting_jobs boolean, has_availability boolean, payments_enabled boolean)`**: definer.
1. `auth.uid()` null → `not_authenticated`.
2. Return the caller's role, the status of their newest application (or null), and, if a `pros` row exists, its own private fields. Also whether they have any availability window, and the D11 flag.

This one call drives the `/pro/` and `/pro/apply/` banners ("Waiting for review", "Background check pending", "Set your hours", "Finish payout setup" once payments are on). Own row only, so no cross-user data.

### 5.2 Replaced (same signature, `create or replace`, grants re-stated)

**`public.accept_job(p_booking_id uuid)`**: Penny's D11 version plus:
1. `auth.uid()` → `not_authenticated`.
2. **B8 → `forbidden`**.
3. Lock the booking where `pro_id = auth.uid()` → `not_found`.
4. `status <> 'requested'` → `invalid_transition`.
5. `scheduled_at <= now()` → `invalid_transition`.
6. Payments on and `payment_secured_at` null → `payment_required` (D11).
6b. **Payments on only (W4-2, Penny; §8 guard 3):** `public.pro_block_reason(auth.uid(), property_id, service, scheduled_at, booking_id, false)` not null → **`pro_unavailable`** (`P0001`, the same word as `assign_pro`, never the reason). It stops a pro whose payout setup lapsed between assignment and accept. The flag is read from `private.feature_flags` directly (missing row = on). Payments off: skipped. SQL: [booking-expiry.md](../specs/booking-expiry.md) §5; tests 22 to 26 there.
7. Update the status. Audit `accept_job`.

Hours, overlap and pause are not re-checked (step 6b passes `false`, trust rules only): assignment checked them, and the pro is choosing to accept.

**`public.start_job(p_booking_id uuid)`**: as today plus **B8 → `forbidden`** (after the role check, before the booking lookup). After the status check: `now() not between scheduled_at - interval '2 hours' and scheduled_at + interval '4 hours'` → **`outside_job_window`** [A, Marco S8].

`create_booking`, `cancel_booking` and `quote_price` are **unchanged** by this ADR. `create_booking` keeps D11's version, so the current `/book/` and `/bookings/` pages keep working. A booking gains a pro only through `assign_pro` or the lead's update.

### 5.3 How the D11 flag reaches this design

| Rule | Payments off (launch) | Payments on (phase 5) |
|---|---|---|
| `pro_block_reason` payout rule | not applied | `payout_status = 'enabled'` required (Stripe needs a destination) |
| `accept_job` | no payment needed | `payment_required` unless secured (Penny's L-c); then `pro_unavailable` if the pro no longer passes the trust rules, payout status included (step 6b, W4-2) |
| Unaccepted request whose date passes | expires lazily (Penny), assigned or not | 30-minute unpaid release (Penny) |
| `complete_job` | no Stripe | capture stays Penny's design, never in this RPC |

### 5.4 Catch-all changes (06 §13 item 11)

- The `security definer` count goes from 5 (after D11) to **13**: the 8 new ones (`list_available_pros`, `assign_pro`, `unassign_pro`, `my_jobs`, `get_job_access`, `complete_job`, `release_job`, `my_pro_status`); `accept_job` and `start_job` are replaced, not added. The catch-all in `supabase/tests/database/06` asserts 13 by name.
- New assertion: `pro_block_reason` is executable by **neither** `anon` nor `authenticated`.
- The `anon` list stays `['keepalive', 'quote_price']`.
- New `private` trigger functions: `check_booking_pro`, `check_pro_zips`, `check_pro_availability`, `check_pro_application` (§4.5). New `private` helpers called only by definer code (accepted, §12.1): `provider_rules()` (the [A] constants in one place, like D11's `booking_rules()`) and `assert_active_pro(uuid)` (B8, `security invoker`). The existing "no client can execute a private function, all pin `search_path`" assertion covers all six.
- R2 scan: no function body in `public` contains `update public.profiles` or `insert into public.pros`.

## 6. Becoming a pro (D7) and the lead's SQL

### 6.1 Flow
1. A signed-in user (role `user`) opens `/pro/apply/` and submits the form. One `pro_applications` row is created as them, with `status = 'submitted'`. They see their status from then on.
2. The lead reads new applications in the dashboard and vets the applicant: ID, background check (vendor still open, Marco M1), a short call.
3. The lead runs §6.2 step A: approved, role `pro`, inactive `pros` row, services.
4. The pro fills in hours and checks their profile at `/pro/`. They are not listed and cannot be assigned while `active = false`.
5. Once the background check passes, the lead runs step B, which activates the pro.
6. Once payments are on (phase 5), a pro must also have `payout_status = 'enabled'` (Penny's webhook) to be assigned.

### 6.2 Lead SQL (dashboard SQL editor only; Ada or Nell files it in the runbook)

```sql
-- New applications
select id, applicant_id, legal_name, phone, service_zips, services, languages, created_at
  from public.pro_applications where status = 'submitted' order by created_at;

-- A. Approve (one transaction). :app = application id.
begin;
with a as (
  update public.pro_applications set status = 'approved', reviewed_at = now()
   where id = :app and status = 'submitted' returning *)
, r as (update public.profiles p set role = 'pro' from a where p.id = a.applicant_id and p.role = 'user' returning p.id)
insert into public.pros (id, public_name, bio, service_zips, languages, years_experience, background_check_status, active)
select a.applicant_id, :public_name /* e.g. 'Ana R.' */, a.bio, a.service_zips, a.languages, a.years_experience, 'pending', false
  from a join r on r.id = a.applicant_id;
insert into public.pro_services (pro_id, service)
select a.applicant_id, s from public.pro_applications a, unnest(a.services) s where a.id = :app;
commit;   -- the role audit trigger records the role change; the zip trigger and the FK check the copied values

-- B. Background check passed: activate.
update public.pros set background_check_status = 'passed', active = true where id = :pro;

-- Reject.
update public.pro_applications set status = 'rejected', reviewed_at = now() where id = :app and status = 'submitted';

-- Requests that need a pro (unassigned, or pending more than 12 hours) [A: 12 h]
select b.id, b.scheduled_at, pr.zip, b.service, b.pro_id, b.pro_assigned_at
  from public.bookings b join public.properties pr on pr.id = b.property_id
 where b.status = 'requested' and b.scheduled_at > now()
   and (b.pro_id is null or b.pro_assigned_at < now() - interval '12 hours')
 order by b.scheduled_at;

-- Candidates for one request, with the reason each is blocked (null = free and eligible)
select p.id, p.public_name, public.pro_block_reason(p.id, b.property_id, b.service, b.scheduled_at, b.id, true) as reason
  from public.pros p, public.bookings b where b.id = :booking order by reason nulls first, p.public_name;

-- Assign (the trigger enforces the trust rules and writes the lead_assign_pro audit row)
update public.bookings set pro_id = :pro where id = :booking and status = 'requested';

-- Remove a pro: deactivate, then unassign their open work (each unassign is audited)
update public.pros set active = false where id = :pro;
update public.bookings set pro_id = null, status = 'requested' where pro_id = :pro and status in ('requested', 'accepted');

-- Retention: delete rejected applications after 90 days [A: Marco, R4]
delete from public.pro_applications where status = 'rejected' and reviewed_at < now() - interval '90 days';
```
Nothing in the API grants the role, approves an application or inserts a `pros` row (R2). The role guard trigger still blocks any role change made through an API request.

## 7. Pages (Piper builds; Wren writes flows and EN/ES copy)

| Page | Who | Reads | Writes |
|---|---|---|---|
| `/services/` | everyone | `service_prices` (active rows: `code, kind, price_cents, per_bed_cents, per_bath_cents, is_test_value`); "from" price via `quote_price` as `anon` | none. Rows with `is_test_value` show "Prices coming soon", never a number (U7, Marco R6) |
| `/pros/` | everyone | `pros` named public columns, active rows, 20 per page (max 50); service filter via `pro_services!inner(service)`; language filter `languages=cs.{es}`; county filter = the county's zips from `service_areas`, then `service_zips=ov.{...}` | none. Bio and name shown with `textContent` (U4) |
| `/pros/?id=<uuid>` | everyone | one `pros` row (public columns) plus its `pro_services`; UUID-validated before any query; unknown and inactive give the same "not found" (U5) | none. A **"Book with Ana R."** link to `/book/?pro=<id>` (P1): it only pre-selects, and availability is still checked at booking |
| `/book/` (new step) | customer | `service_areas` (show "We do not serve this ZIP yet" before booking); `list_available_pros` for the chosen property, service and 15-minute time | `create_booking` (unchanged), then `assign_pro` if a pro was picked. On `pro_unavailable` the booking stays and the page offers another pick or "Any available pro" |
| `/bookings/` | customer | `bookings` (own) incl. `pro_id`, `pro_assigned_at`; the pro card from `pros` public columns (new policy); Realtime on own bookings | `assign_pro` ("Choose another pro" while `requested`); `unassign_pro` ("Any available pro" in the same sheet while `requested`); `cancel_booking` (unchanged). Both RPCs return their refusal word as the result (§12.3) |
| `/pro/apply/` | signed-in `user` | own `pro_applications`; `my_pro_status`; `service_areas` and active `service_prices` for the choices | insert own application; delete own `submitted` row |
| `/pro/` Jobs | pro | `my_jobs`; Realtime on `bookings` filtered `pro_id=eq.<uid>` only (R12); job detail calls `get_job_access` on open and keeps the result **in memory only**, cleared on `pagehide` (R8, W6) | `accept_job`, `release_job`, `start_job`, `complete_job` |
| `/pro/` Services | pro | own `pros` row (public columns); own `pro_services`; `service_areas`; active `service_prices`; `my_pro_status` | update own `pros` (`public_name, bio, service_zips, languages, years_experience, accepting_jobs`); insert or delete own `pro_services` |
| `/pro/` Availability | pro | own `pro_availability` | insert, update, delete own windows. Show `availability_overlap` and `availability_limit` as field messages |

All `/pro/*` pages are network-only and `no-store` (W3, B4). No page calls a Netlify Function for any of this: every call is a direct RPC or REST request with the user's token, and the database enforces every rule. **No new function, scheduled job, Blobs store or env var** is needed. A Blobs throttle in a function would not help, because a token can call the RPC directly (finding M4).

New states that need EN/ES copy (Wren): "Choose a pro" / "Any available pro"; "Waiting for {name} to accept"; "{name} can't take this one: choose another pro or let us find one"; `pro_unavailable`; `outside_job_window`; the `/pro/` banners from `my_pro_status`; the empty list "No pros are free at this time: try another time or let us find one".

## 8. Consequences

**Good**
- No pro can pull a customer's address or lockbox code to themself (T6 closed by design). Notes are windowed and every read is audited (R7, R8).
- It works while payments are off, with no dependency on `payment_secured_at`.
- The build is small and additive:
  - 4 tables (`service_areas`, `pro_services`, `pro_availability`, `pro_applications`), 2 column changes and 3 triggers;
  - 7 new RPCs and 2 replaced RPCs, plus the B10 fix;
  - no new function, scheduled job, Blobs store or deploy-cost item.
- `create_booking` is untouched, so current pages keep working.
- "Book Ana again" (Marco L1) falls out for free: the customer already picks.
- Penny gets a known destination for most bookings.

**Costs and how we handle them**
- **Fill rate depends on the lead for "any pro" and stuck requests.** This is fine at launch volume. The §6.2 query is the daily check. Marco M4's manual WhatsApp or email to pros still applies until Web Push (L3). If the lead's queue grows, the next step is an ADR for either (i) a `super_admin`-only `assign_pro_admin` RPC behind `aal2` or (ii) an opt-in open pool limited to address-free previews, with Argus's review.
- **An assigned pro may never answer.** There is no auto-timeout (no scheduled job, O7). The customer can switch pros, the lead's query flags anything pending for more than 12 hours, and D11 expires the request when its date passes.
- **Slot probing.** `list_available_pros` tells a signed-in customer with a property whether a pro is free at a given 15-minute start. It never returns schedules (T7). Residual risk: an attacker with an account and a property can map one pro's free/busy slots with many calls. There is no database-side rate limit. Argus decides whether that is acceptable or needs a counter table (§10).
- **More definer functions** (13) to review against 06 §13.
- **Pros still `select` their own `bookings` rows directly** (existing policy, needed for Realtime), including `stripe_payment_intent` and the fees (T11, Low). `my_jobs` is what the UI uses. Replacing the table grant on `bookings` with column grants is a follow-up for Rowan, not in this migration.
- **Payments (phase 5; decided by Penny 2026-12-10 for W4-2, Argus's go-live gate; Argus signs it off).** The pro can change after a PaymentIntent exists (the customer replaces the pro, a pro declines or releases, the lead assigns), and an "any pro" booking has no pro when the customer pays. **Chosen: option (1), separate charges and transfers.**
  - **Why not (2)**, a destination charge created at `accept_job`: D11's L-c rule needs the payment secured *before* a pro can accept, so the intent must already exist, and creating it later would need the customer present to confirm a card at a moment the customer did not choose. **Why not (3)**, cancel and re-create the hold on every pro change: a second checkout inside the 30-minute window, a new authorization on the customer's card each time, a window with no hold, and a lead's assignment has no customer there to confirm.
  - **The charge.** `bookings-create` creates the PaymentIntent for `total_cents` (usd, `capture_method: manual`) with `metadata.booking_id` and `transfer_group: booking-<id>`, and **no `transfer_data`, no `on_behalf_of` and no `application_fee_amount`**. The platform holds the money, so a pro change never touches the intent. Capture on completion is unchanged.
  - **The transfer.** After a successful capture the same function calls `transferToPro` in `_lib/stripe-writes.ts`: `transfers.create({ amount: pro_cents, currency: 'usd', destination, source_transaction: <the captured charge>, transfer_group }, key booking-<id>-transfer)`. `pro_cents` is the captured amount minus the booking fee and the commission, from the fee module and the stored cents, never from the client; the platform keeps the rest. The pro paid is the booking's `pro_id` at that moment. After `start_job` it cannot change (the assign trigger needs `requested`; `release_job` refuses `in_progress`), so the pro who started and completed the job is the pro who is paid.
  - **Guard 1: `checkStoredIntent(booking, action)`** (ADR 0002 §8.7) gains three checks on every action, capture and cancel included: `transfer_data`, `on_behalf_of` and `application_fee_amount` must be null. An intent that carries a destination is not one we created, and it gets `409 payment_mismatch` with no write and the alert `stripe_write_mismatch`. With this model the intent has no destination to go stale; the only place a destination exists is the transfer, so that is where it is verified.
  - **Guard 2: `checkTransferDestination(booking)`** returns a branded `VerifiedDestination`, the only argument `transferToPro` accepts (the same pattern as `VerifiedIntent`). It reads the stored `stripe_account_id` of the booking's **current** `pro_id` (never an id from the request; through a narrow RPC, written by Rowan in the phase 5 migration, that returns it for a booking that is `in_progress` or `completed` and has a `pro_id`), retrieves the account with the read-only key, and requires `account.id` equal to the stored id and `payouts_enabled` and `charges_enabled` true [A: confirm the exact Express field to test (`capabilities.transfers` is `active`) on the Stripe docs before coding]. A mismatch is `409 payment_mismatch` (alert check name `destination`); a Stripe 5xx, timeout or 429 on the retrieve is `503 payment_unavailable`.
  - **If the transfer itself fails** (the pro's account was restricted after accept): the customer's money is already correctly captured and stays on the platform. The function answers success for the capture, raises the alert `transfer_failed`, the pro sees "payout pending", and the same call is retried under the same idempotency key once the account is payout-enabled again, or the lead decides. Nothing is lost or sent to a wrong account.
  - **Guard 3: `accept_job` re-runs eligibility with payments on.** After the `payment_required` check it calls `public.pro_block_reason(auth.uid(), property_id, service, scheduled_at, booking_id, false)`; any non-null result raises `pro_unavailable` (the same word as `assign_pro`, never the reason). It stops a pro whose payout setup lapsed between assignment and accept from accepting a secured job. `false` means trust rules only, so hours, overlap and a pause do not block a pro who chose to accept. With payments off nothing changes. This is **§5.2 step 6b** (built in `20261210100400`); the SQL is in [booking-expiry.md](../specs/booking-expiry.md) §5, tests 22 to 26.
  - **Refunds and disputes under (1).** Before capture: cancel the hold, no transfer exists. After the transfer: a refund (`refundIntent`) plus `transfers.createReversal` for the pro's share, as the cancellation policy says; both only through `_lib/stripe-writes.ts` with verified inputs. `reverse_transfer` and `refund_application_fee` belong to destination charges and are not used. A dispute debits the platform balance either way; a reversal of the pro's share follows the policy. The webhook still never calls a Stripe write.
  - **Cost.** One more Stripe call per job (the transfer), a transfer-failure path, and the platform is the merchant of record. The skill `stripe-connect-payments` and `knowledge/payments-engineer/docs/stripe-connect-charges-fees.md` still describe destination charges with `application_fee_amount`: **`agent-builder` must update them** before phase 5 code is written.
  - **Go-live.** W4-2 is a precondition in [booking-expiry.md](../specs/booking-expiry.md) §7.
- **Metrics change:** Marco's fill rate becomes "requests accepted within X of creation", and "picked vs any pro vs lead-assigned" is countable from `booking_events` (`assign_pro`, `lead_assign_pro`).

## 9. Alternatives (rejected) and the draft decision row

- **(a) Open pool** (Marco S6/S7): rejected for this release because of T6 High, the secured-payment gate that cannot hold, and the unknown payment destination (§2). It stays possible later with its own ADR.
- **(b) Customer must pick, no fallback:** rejected because its fill rate with 10 to 25 pros is poor, and (c) costs almost nothing more.
- **Open pool with the address hidden until 2 hours before:** this still lets any pro claim and then read notes in the window, and the claim-and-release loop remains. Rejected.
- **Pros apply to jobs and the customer approves:** a second marketplace loop, more build and more waiting. It can come later.
- **`create_booking(..., p_pro_id)` overload:** rejected. PostgREST overloads with defaults are ambiguous, and a drop-and-recreate would change the function current pages use. `assign_pro` is needed anyway for "choose another pro".

**Decision row D12** (accepted by the lead on 2026-12-10; the text in [decisions.md](../decisions.md) is authoritative, this is the row as proposed):
> | D12 | 2026-12-10 | **Provider model for launch: the customer picks a free pro; the lead assigns the rest.** The customer chooses from pros that `list_available_pros` reports free and eligible for their own property and time, or chooses "Any available pro". The assigned pro accepts or declines. Unassigned or declined requests are re-picked by the customer or assigned by the lead in the SQL editor, where a trigger applies the same trust checks. **No pro can assign themself (no open pool, finding T6).** Address and access notes come only from `get_job_access` inside the job window, with an audit row. Becoming a pro stays the lead's SQL (D7). See [ADR 0003](adr/0003-provider-model.md). Needs D11. | Accepted |

## 10. Open points for others

| Who | What |
|---|---|
| **Maria (lead)** | **Done 2026-12-10:** approved (c) over Marco's (a) (M2), D12, the daily assignment duty, and D11 first. Still hers: the daily §6.2 query. |
| **Argus** | Sign off: (1) customers may **replace a pending pro** before acceptance, a widening of R5's "unassigned"; (2) U1's column list changes: `hourly_floor_cents` leaves the public list, and `reviews_count`, `jobs_completed`, `languages`, `years_experience` join it, all from the same active-only policy; (3) slot probing via `list_available_pros` (§8); (4) `customer_name` (the customer's own `display_name`) returned by `get_job_access`; (5) the lead-path trigger audit with a null actor. Also note the E2 versus D11 conflict, which is outside this ADR: Argus asks the cap to count accepted-but-not-started jobs with a cap of 3, while Penny proposes 10 counting `requested` only. **Decided with D11 (2026-12-10):** 10 while payments are off, counting `requested` plus `accepted` with a future date; 3 unpaid `requested` while on. |
| **Marco** | Confirm the [A]s: 3 h job length, notes window 2 h before to 12 h after (he proposed 24 h before), start window 2 h before to 4 h after, the 30-day re-apply wait, 90-day retention, the 12-hour "stuck" mark, the language list, `/pro/apply/` instead of `/pros/apply/`. S6/S7 and the board metrics change. |
| **Penny** | Choose the phase 5 charge shape for a pro that can change before start (§8). Confirm the payout rule is behind the flag. `cancel_booking` with no pro (S11) is unchanged here, and it is moot while off. |
| **Rowan** | One migration as in §4 and §5, after D11's; the `service_areas` seed with its source; the pgTAP below; the fixture edits in §11.2. |
| **Tessa** | The pgTAP plan (§11) and the Playwright cases (§11.3). |
| **Piper, Wren** | The pages and states in §7. |
| **Ada or Nell** | File the §6.2 SQL in the lead's runbook. |

## 11. Tests

### 11.1 pgTAP: new file `supabase/tests/database/09_provider_model.test.sql`
(Files 07 and 08 are Penny's.) Fixtures: a customer C with a property in a seeded zip; strangers S and S2; pros P1 and P1b (both active, passed, offer `standard`, serve the zip, Monday 08:00 to 18:00), P2 (same but inactive and pending), P3 (wrong zip), P4 (no `standard`), P5 (paused), P6 (active pro who owns the property's twin), a role-`user` U. Use a fixed clock where windows matter (`set local` a test `now()` via fixture times relative to `now()`).

**Tables and grants**
1. `anon` selects each public `pros` column. `hourly_floor_cents`, `accepting_jobs`, `background_check_status`, `payout_status`, `stripe_account_id`, `created_at` → `42501`. `select *` → `42501`. An inactive pro gives 0 rows (U1).
2. `authenticated` (non-party) cannot select those private `pros` columns either.
3. A customer reads the public columns of the pro on their own booking after the pro becomes inactive; a stranger gets 0 rows.
4. A pro updates their own `public_name` (1 to 40) and `accepting_jobs`. A 41-character name → `23514`. Another user's row → 0 rows. `rating`, `reviews_count`, `jobs_completed`, `active`, `background_check_status` → `42501` (U2).
5. R3: `update pros set active = true` while `pending` (as owner) → `23514`.
6. The zip trigger: a pro sets `service_zips` with an unseeded zip → `invalid_input`; with a seeded one → ok.
7. `service_areas`: `anon` reads; `anon` and `authenticated` insert → `42501`.
8. `pro_services`: `anon` sees only active pros' rows. A pro inserts own `standard`. Inserting for another `pro_id` → refused. An add-on code or an inactive service → refused. A `user` inserts → refused. Deleting own works. Deleting another's → 0 rows. Update → `42501`.
9. `pro_availability`: `anon` select → `42501`. A pro inserts, edits and deletes own. Another pro and a customer read 0 rows and cannot write. A `user` insert → refused. An overlapping window on the same weekday → `availability_overlap`. A 22nd window → `availability_limit`. `end_min <= start_min` → `23514`.
10. `pro_applications`: U inserts own → `submitted`. Inserting with `applicant_id` or `status` → `42501` (no column grant). A second open application → `23505`. Update anything → `42501`. A stranger reads 0 rows. U deletes own `submitted` → ok. After `approved` → delete affects 0 rows. A pro or `super_admin` insert → refused. Re-applying within 30 days of `rejected` → refused; after 31 days → ok. `consents_to_check = false` → `23514`. A bad phone → `23514`. `anon` → `42501`.
11. B10: sign-up metadata `{display_name}` → stored; only `{full_name}` → stored; only `{name}` → stored; `{display_name, full_name}` → `display_name` wins; none → null; `{role: 'super_admin'}` → role `user`.

**Eligibility and matching**
12. `pro_block_reason` → null for P1, then the right word for P2 (`inactive`), P3 (`zip`), P4 (`service`), P5 (`paused`), a `user` (`not_pro`), the property owner (`own_property`), outside hours (`hours`), and an overlapping pending or accepted job (`overlap`). With `p_check_schedule = false`, P5, hours and overlap → null.
13. Payout rule: flag off → P1 eligible with `payout_status = 'pending'`; flag on → `payout`; a missing flag row → `payout` (missing = on).
14. DST: a window 09:00 to 17:00 on the Monday after the November change and after the March change. A 09:00 local job is eligible on both dates, and an 08:00 job is not.
15. `pro_block_reason` is executable by neither `anon` nor `authenticated` → `42501`.
16. `list_available_pros`: C gets P1 and P1b only (none of P2 to P6), with exactly the seven columns. After P1 is assigned to an overlapping booking, only P1b. A stranger's property → `not_found`. `anon` → `42501`. A 10:07 start, a past time, or more than one year ahead → `invalid_input`. An inactive service or an add-on code → `invalid_input`. No pro is returned for an unserved zip.

**Assignment**
17. `assign_pro`: C assigns P1 → `assigned`, `pro_assigned_at` set, one `assign_pro` event; the same call again → `assigned`, no new event.
18. Refused with `pro_unavailable`: P2 to P5, a `user`, the owner, outside hours, and overlap. Every one gives the same word and no detail.
19. P1 calls `assign_pro` on C's booking (a pro assigning themself) → `not_found`. A stranger → `not_found`. `anon` → `42501`.
20. Replace pending P1 with P1b → `reassign_pro`. After P1 accepts, any assign → `invalid_transition`. On a cancelled or expired booking → `invalid_transition`.
21. After P1 declines, C re-assigns P1 → `pro_unavailable`; the lead's update to P1 → ok.
21b. `unassign_pro` (built; 09 "unassign_pro" block): authenticated-only execute, definer with an empty `search_path`; a pending assigned booking → `unassigned`, `pro_id` and `pro_assigned_at` null, status still `requested`, one `unassign_pro` event; again → `unassigned` (no new event); a never-assigned booking → `unassigned`; accepted or cancelled → `invalid_transition`; null → `invalid_input`; unknown or someone else's → `not_found` (all returned, not raised); every call (success, no-op or refusal) counts toward the shared rate budget, and the 61st in the hour raises `rate_limited` and changes nothing; a pro or another customer → `not_found`. Also asserted: `unassign_pro` rows do not count toward `assignment_limit` (4 assigns and 3 unassigns still allow the 5th assign; the 6th is refused).
22. Two parallel assignments of P1 to two overlapping bookings (two sessions, or `lock_timeout` plus sequential with the first uncommitted): exactly one wins.
23. The trigger, as owner with no JWT claims: assigning an inactive pro → `pro_unavailable`; assigning a paused pro (trust-only) → ok, with a `lead_assign_pro` event (actor null); assigning on an `accepted` booking → `invalid_transition`; unassign from `accepted` with status back to `requested` → ok, `lead_unassign_pro`, `pro_assigned_at` null.

**Pro actions**
24. `my_jobs`: P1 sees the assigned booking without `address_line`, `access_notes` or the customer id (column list check); `earnings_cents = price - commission`; a `user` → `forbidden`; another pro sees 0 rows.
25. `accept_job`: P1 → `accepted`. P2-like (assigned, then deactivated by the lead) → `forbidden`. A past `scheduled_at` → `invalid_transition`. Flag on and unsecured → `payment_required` (D11 case kept).
26. `get_job_access` with a fixed clock:
    - accepted, 3 h before start → address and `customer_name`, notes null, no audit;
    - 1 h before → notes plus one `read_access_notes` event;
    - 13 h after start (still `accepted`) → notes null;
    - 25 h after → `not_found`;
    - `requested` (not accepted) → `not_found`;
    - after `completed` → `not_found`; `cancelled` → `not_found`;
    - another pro, the customer, a `user` → `not_found` or `forbidden` (no row);
    - an inactive pro → `forbidden`; `anon` → `42501`.
27. `start_job`: 3 h before → `outside_job_window`; 1 h before → `in_progress`; 5 h after → `outside_job_window`; an inactive pro → `forbidden`.
28. `complete_job`: from `in_progress` → `completed`, `jobs_completed` +1, one event; from `accepted` → `invalid_transition`; another pro → `not_found`; an inactive pro → `forbidden`; `payment_status` and `captured_*` unchanged (E4).
29. `release_job`: from `requested` → `decline_job`; from `accepted` 3 days out → `release_job`; 10 h out → `release_job_late`; each gives `pro_id` null and status `requested`. From `in_progress` → `invalid_transition`. A stranger → `not_found`.
30. `my_pro_status`: U sees role `user` and `submitted`; P1 sees its own flags; no argument can name another user.

**Catch-all (edit 06; numbers after D11)**
31. The definer count is 13, with the names listed in the label.
32. The `anon` list is still `['keepalive', 'quote_price']`.
33. `pro_block_reason` is not executable by `authenticated`.
34. No `public` function body contains `update public.profiles` or `insert into public.pros` (R2).
35. The private-function assertion still passes with the three new triggers.
36. Every new table has RLS on and no `anon` write grant (the existing catch-alls cover this once the tables exist).

### 11.2 Edits to existing tests (they fail otherwise)
- `02`: `hourly_floor_cents` is no longer selectable by `anon` or `authenticated`; update any assertion that selects it. Pro fixture zips (33101, 33301) must be in the `service_areas` seed.
- `03` and `05`: pro fixtures inserted with `active = true` must also set `background_check_status = 'passed'` (R3). In `05`, the booking that the test accepts and then starts (`c0...01`, now `now() + 2 days`) moves to about `now() + 1 hour` so `start_job` is inside its window. Add an "outside window" case.
- `06`: the definer count and its label (§5.4); add the `pro_block_reason` assertion.

### 11.3 Playwright (iPhone, Pixel, desktop; EN and ES; axe)
- Signed out: `/services/` (test values show "Prices coming soon") and `/pros/` with filters, an empty state and a profile that is unknown or inactive.
- `/book/`: pick a free pro → booked and pending. "Any available pro" → unassigned. A pick that became busy → `pro_unavailable` message, the booking kept, a re-pick works.
- `/pro/apply/`: valid, invalid, duplicate and withdraw.
- `/pro/`: edit services, zips and hours (overlap message); accept; job detail shows notes only in the window; after `pagehide`, no notes in any storage (R8); decline returns the booking to the customer with "choose another pro".
- `/bookings/`: the pro card after accept; "Choose another pro" while pending.
- A bio of `<img src=x onerror=alert(1)>` renders as text (U4).

## 12. Review of the built migration (Wave 4, 2026-12-10, Lloyd)

Reviewed `supabase/migrations/20261210100400_provider_model.sql` and its interaction with `20261210100300_booking_expiry.sql` (D11). The local suite (`supabase/tests/run-local.sh`, Postgres 16 with the shim) passes: 8 files, 523 tests. Nothing was applied to a live project. **Verdict: the migration matches this ADR and is approved for the repository, with the follow-ups in §12.2.** It is not ready for launch until the full `service_areas` seed lands (§12.2, F2). The lead approved D11 and D12 on 2026-12-10.

### 12.1 Accepted deviations (folded into §4 and §5 above)

| # | Deviation | Ruling |
|---|---|---|
| 1 | The 30-day re-apply wait is a trigger, `private.check_pro_application()` (`reapply_too_soon`, `P0001`), not a policy clause. A fourth `private` trigger. | **Accepted.** The number lives in one place (`provider_rules()`), and the client gets a word it can show. Rowan switched the code from `42501` to `P0001` in the final round, like every other business word; clients still match the word, not the code (§12.3). The 09 test asserts `P0001`. |
| 2 | `service_areas` holds 8 hand-entered fixture ZIPs; `www2.census.gov` was unreachable from the build environment. | **Accepted for the repository only. Launch blocker** (F2). |
| 3 | The language list is in `provider_rules()` and in the two CHECK constraints, with a pgTAP equality assertion. | **Accepted.** A CHECK runs as the caller and cannot read `private`; the assertion keeps the three copies equal. |
| 4 | ADR test 22 (two parallel assignments) is not in pgTAP: it needs two sessions. Lock order is booking, then pro. | **Accepted with a follow-up** (F4). Verified by hand on 2026-12-10 with two `psql` sessions on the local stack: customer A assigned P1 and held the transaction; customer B's overlapping `assign_pro` for P1 waited on the `pros` row lock, then failed with `pro_unavailable` once A committed. Every path that locks both takes the booking first, then the pro (`assign_pro`, `complete_job`); `check_pro_availability` and a pro's own `pros` update lock only the pro. No cycle. |
| 5 | `private.assert_active_pro(uuid)`: the B8 check as one helper, `security invoker`, no client execute. | **Accepted.** One B8 rule instead of four copies. It is a non-trigger helper in `private`, like D11's `booking_rules()`; the skill wording "only trigger-only functions live in `private`" is out of date (F5). |
| 6 | `bookings.pro_declined_at`: set by `release_job`, cleared by the assign trigger. | **Accepted** (§4.6). |
| 7 | D11's payments-off cap counts `requested` plus `accepted` with a future date (cap 10). | **Accepted as D11's rule.** It already counts what Argus's E2 asked for; the lead set the number to 10 with D11 on 2026-12-10 (3 unpaid `requested` while payments are on). Started (`in_progress`) jobs never count. |
| 8 | `public.pro_block_reason` stays in `public` with execute revoked from `public`, `anon` and `authenticated`. | **Confirmed acceptable.** Two layers: no client can execute it (09 test 15 and the 06 catch-all), and it is `security invoker`, so even a mistaken grant would run as the caller, who has no usage on `private` (constants and the flag) and sees `pros` and `pro_availability` only through RLS. PostgREST's default OpenAPI mode follows privileges, so it is not even listed. Moving it to `private` would be marginally tidier but changes the runbook and the tests for no security gain. |

### 12.2 Findings and owners

| ID | Severity | Finding | Fix | Owner |
|---|---|---|---|---|
| F2 | **Medium, launch blocker** | `service_areas` has 8 ZIPs. Until the full list loads, real pros cannot be approved: §6.2 step A copies their ZIPs into `pros`, and the zip trigger refuses any unseeded one (`invalid_input`, `service_zips`). | A follow-up migration loads the three counties (`insert ... on conflict do nothing`) and replaces the PROVISIONAL comment with the file name and download date. Points for the source: the Census ZCTA-to-county file has **no city names** and some ZCTAs **span two counties** (rule needed, e.g. include if any part is in a served county, label with the largest land-area share); P.O. Box ZIPs such as **33101** may not be ZCTAs, so keep the fixture rows. The HUD-USPS ZIP-County crosswalk (has the USPS city and a residential ratio, needs a free HUD token) is an alternative. The lead can download the file, or allow the host for the session that builds it. | Rowan (migration), Marco (source and inclusion rule), lead (network or download) |
| F4 | Medium | The parallel-assignment property (no double booking) has no automated test. | Add the two-session script as a CI step after `run-local.sh` (two `psql` clients, one holding the transaction). Required before assignment is used in production. | Tessa |
| F9 | Low | The lead-path audit row in `private.check_booking_pro()` writes `from_status = new.status`, so a lead unassign of an `accepted` job is recorded as `requested -> requested`. | Use `old.status, new.status`; 09 test 23 asserts `from_status = 'accepted'`. The migration is not applied anywhere yet, so edit it in place; otherwise in a follow-up. | Rowan, Tessa |
| F10 | Low | `assign_pro` step 6 queries `private.booking_events` by `booking_id`, which has no index (a sequential scan that grows with every audit row, on the 500 MB Free plan). | `create index booking_events_booking_id_idx on private.booking_events (booking_id);` (additive). | Rowan |
| F11 | Low | D11 expires an unpaid past-date request only inside the same customer's next `create_booking`. Until then it stays `requested`: it shows in `my_jobs` as a new request (`accept_job` refuses it), it blocks the pro's overlap check for up to 3 hours after its start, and the lead's `update` can still assign a pro to it (the trigger has no date check). | UI: show `requested` with `scheduled_at <= now()` as "Expired" in `/pro/` and `/bookings/`. SQL (optional, later migration): ignore past `requested` rows in the overlap check; refuse an assign in the trigger when `new.scheduled_at <= now()` (`invalid_transition`). | Piper (UI), Rowan (SQL) |
| F12 | Low | `public_name` may be null and a pro may clear it (update grant, the CHECK allows null), so `list_available_pros` and `/pros/` can show a nameless pro. | Add `check (not active or public_name is not null)` (fixtures that insert active pros need a name), or treat a null name as `inactive` in `pro_block_reason`. | Rowan, Marco |
| F13 | Low | `create_booking` (D11 body, unchanged here) accepts a property in an unserved ZIP; nobody can ever be assigned (`pro_unavailable` for the customer and the lead), and the request waits until its date passes. | Now: `/book/` checks `service_areas` first (§7). Later: a server check in `create_booking`, raising the new word `zip_not_served` (`P0001`). | Piper (now), Rowan with Penny (later; she owns the current body) |
| F14 | Low (fails closed) | D11's go-live pre-flight (booking-expiry §7 step 1) must return 0 rows with `status in ('accepted','in_progress','completed','disputed')` and no payment. With this ADR, pros accept and complete unpaid jobs while payments are off, so it will never be 0. | Scope the pre-flight to open work (for example `accepted` or `in_progress` with `scheduled_at > now() - interval '1 day'`) and handle history separately. | Penny |
| F15 | Low | `book.error.openLimit` says "3 requests" in EN and ES, but the payments-off cap is 10. `openLimitMax` (with `{max}`) is unused. | Use a sentence without a number, since the browser cannot read `booking_rules()`. | Wren (copy), Piper |
| F5 | Info | The `system-architecture` and `supabase-rls` skills say only trigger functions live in `private`; `booking_rules()`, `provider_rules()` and `assert_active_pro()` are definer-only helpers there. 06 §13 item 11 should list the six new `private` functions. | Reword to "trigger functions and helpers called only by definer code". | Ada (skills), Argus (06 §13) |
| F16 | Info | The migration header says "four functions" are replaced; there are three. | Comment fix. | Rowan |

### 12.3 Error words the front end must map

None of these flows goes through a Netlify Function (§7), so the browser receives PostgREST's error JSON (`code`, `message`, `details`). **Match the word in `message`** (and `details` for `invalid_input`), as `src/booking/api.ts` already does, and test the specific words before any branch on `code` or HTTP status: `P0001` is shared by most business words, and `42501` by `forbidden` and plain RLS or grant refusals. If a function ever wraps these calls, it maps them in `_lib/http.ts` to the HTTP status in the last column.

**Two RPCs answer with data, not errors (W4-1):** `assign_pro` and `unassign_pro` return `text`. A refusal arrives as **HTTP 200 with the word as the result** (`"pro_unavailable"`, `"assignment_limit"`, `"invalid_transition"`, `"not_found"`, `"invalid_input"`); success is `"assigned"` or `"unassigned"`. The client compares the returned value with the success word and treats **anything else as a refusal**, mapped by the same rows below; an unknown word is a generic error, never success. Only `not_authenticated`, `rate_limited` and `42501` arrive as PostgREST errors from these two. Every other RPC still raises its words.

| Word (`message`) | Raised by | SQLSTATE | What the UI does (EN/ES copy: Wren) | If wrapped |
|---|---|---|---|---|
| `pro_unavailable` | `assign_pro` (any eligibility reason, a pro who declined this booking; **returned** as the result); the trigger on the lead's update (raised) | P0001 when raised | Keep the booking. "{name} can't take this one: choose another pro or let us find one." Reload `list_available_pros`. Never say why. | 409 |
| `pro_unavailable` | `accept_job` step 6b, **payments on only** (the pro no longer passes the trust rules, payout status included; W4-2) | P0001 | On `/pro/`: "You can't accept this job right now." Reload `my_pro_status` and show its banner (for example "Finish payout setup"); the reason comes from the pro's own status, never from this error. The booking is unchanged. Phase 5 only. | 409 |
| `rate_limited` | `list_available_pros`, `assign_pro` and `unassign_pro`: one shared budget per user, **60 calls an hour and 300 a UTC day** (`provider_rules()`, W4-1). Always **raised**, also by the two RPCs that return their other words | P0001 | Keep the booking and the form. "Too many tries. Please wait a few minutes and try again." No automatic retry. | 429 |
| `assignment_limit` | `assign_pro` (**returned**): at most **5** customer assignments (`assign_pro` plus `reassign_pro`) per booking (`provider_rules().max_assignments`, W4-4); the lead's own assignments and `unassign_pro` do not count | (returned) | Keep the booking as it is. "You've changed pros on this request several times. We'll find a pro for you." Hide "Choose another pro" for this booking; "Any available pro" (`unassign_pro`) stays available, and the booking waits for the lead's assignment. | 409 |
| `outside_job_window` | `start_job` | P0001 | "You can start this job from 2 hours before until 4 hours after its start time." The numbers come from `provider_rules()`; keep the copy in step with it. | 409 |
| `reapply_too_soon` | insert into `pro_applications` (trigger `check_pro_application`) | P0001 | `apply.error.reapply` with `{date}` = the applicant's own rejected `reviewed_at` + 30 days (they can read it). | 409 |
| `open_booking_limit` | `create_booking` | P0001 | Already mapped (`book.error.openLimit`); fix the number (F15). | 409 |
| ZIP not served | **No database word today.** `service_areas` lookup (client), an empty `list_available_pros`, `pro_unavailable` on assign, `invalid_input` with `details = 'service_zips'` when a pro saves ZIPs | P0001 / 22023 | Check `service_areas` before booking, on the apply form and on the pro's ZIP editor: "We don't serve this ZIP yet." If F13 lands, map `zip_not_served` too. | 422 |
| `invalid_input` + `details` | `availability_overlap`, `availability_limit` (availability trigger); `service_zips` (zip trigger); `service` (`list_available_pros`) | 22023 | Field messages on `/pro/` (Availability, Services) and `/book/`. | 400 |
| `payment_required` | `accept_job` when payments are on | P0001 | Phase 5 only: "Waiting for the customer's payment." | 409 |
| `invalid_transition` | `assign_pro` after accept, past date or ended, and `unassign_pro` on anything not `requested` (both **returned**); `release_job` from `in_progress`; `complete_job` not started (raised) | 55000 when raised | "This booking has changed." Reload. | 409 |
| `not_found` / `invalid_input` from `assign_pro` and `unassign_pro` | missing or someone else's booking; a null argument (**returned**, no `details`) | (returned) | `not_found`: show not found and reload the list. `invalid_input`: a client bug; generic error, no retry. | 404 / 400 |
| `not_found` / `forbidden` / `not_authenticated` | all other RPCs (raised); `not_authenticated` is raised by `assign_pro` and `unassign_pro` too | P0002 / 42501 / 28000 | As today. `forbidden` on `/pro/` means "not active yet": show `my_pro_status` banners. | 404 / 403 / 401 |

### 12.4 Down path (reversibility)

The migration runs in one transaction, so a failure part-way leaves nothing behind. **Pre-flight before applying it to a project with data** (each must return 0, or the step fails): `select count(*) from public.pros where active and background_check_status <> 'passed';` (the R3 constraint), and `select count(*) from public.pros p, unnest(p.service_zips) z where z not in (select zip from public.service_areas);` (not rejected by the trigger, which only fires on writes, but such a pro could never be assigned).

**Soft rollback first (no data loss, no deploy):** stop new assignments with `revoke execute on function public.assign_pro(uuid, uuid), public.list_available_pros(uuid, text, timestamptz) from authenticated;` and the lead stops assigning. Pros can still finish or release the work they hold. Re-grant to undo.

**Full down** (a new migration, only if the feature is abandoned; export `pro_applications`, `pro_availability` and `pro_services` first, because the Free plan has no downloadable backups). Verified on 2026-12-11 (the W4 objects included: rate counters and prune with its guarded `pg_cron` unschedule, the name-change audit, `booking_events.db_user` and its index, `unassign_pro`): after applying it to a database with all six migrations, `pg_dump --schema-only` of the database is identical to one built from migrations `100000` to `100300` only (grants and function bodies included), and the up migration applies cleanly again afterwards.

```sql
begin;
-- Decide first: under the old rules any 'pro' may accept a booking that has their pro_id. To be safe, unassign open
-- requests: update public.bookings set pro_id = null where status = 'requested' and pro_id is not null;
-- (run it BEFORE dropping the trigger, so each row gets a lead_unassign_pro audit row).

-- 1. Restore the three replaced functions: copy them verbatim, with their revoke and grant lines, from
--    accept_job      -> 20261210100300_booking_expiry.sql (the D11 body)
--    start_job       -> 20261210100200_booking_rpcs.sql   (as create or replace)
--    handle_new_user -> 20261210100000_profiles_roles.sql (as create or replace)
-- 2. The new RPCs and helpers.
drop function public.my_pro_status();
drop function public.release_job(uuid);
drop function public.complete_job(uuid);
drop function public.get_job_access(uuid);
drop function public.my_jobs();
drop function public.unassign_pro(uuid);
drop function public.assign_pro(uuid, uuid);
drop function public.list_available_pros(uuid, text, timestamptz);
-- 2b. Rate limit and scheduled prune (W4-1, W4-10). The two RPC families above called rate_limit_hit, so drop it after them.
--     pg_cron is optional (the up migration skips it where it does not exist), so unschedule only if the job is there.
--     The pg_cron extension itself stays installed (Supabase manages it, and other jobs may use it).
do $down$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'cleanconnect-prune-counters') then
      perform cron.unschedule('cleanconnect-prune-counters');
    end if;
  end if;
end $down$;
drop function private.prune_counters();
drop function private.rate_limit_hit(uuid);
drop table private.rate_counters;
-- 3. bookings.
drop trigger bookings_check_pro on public.bookings;
drop function private.check_booking_pro();
drop function private.assert_active_pro(uuid);
drop function public.pro_block_reason(uuid, uuid, text, timestamptz, uuid, boolean);
drop index public.bookings_pro_open_idx;
alter table public.bookings drop column pro_declined_at, drop column pro_assigned_at;
-- 4. New tables (their triggers go with them).
drop table public.pro_applications;  drop function private.check_pro_application();
drop table public.pro_availability;  drop function private.check_pro_availability();
drop table public.pro_services;
-- 5. pros.
drop trigger pros_check_name on public.pros;                    -- W4-8: reserved names and the name-change audit
drop function private.check_pro_name();
drop table private.pro_name_changes;                            -- audit history of name changes goes with it (export first if wanted)
drop trigger pros_check_zips on public.pros;
drop function private.check_pro_zips();
drop policy "pros: a customer reads the pro on their own booking" on public.pros;
alter table public.pros drop constraint pros_active_needs_passed_check;
alter table public.pros drop column public_name, drop column languages, drop column years_experience,
                        drop column reviews_count, drop column jobs_completed, drop column accepting_jobs;
revoke select, update on public.pros from anon, authenticated;
grant select (id, bio, service_zips, hourly_floor_cents, rating, active) on public.pros to anon, authenticated;
grant update (bio, service_zips) on public.pros to authenticated;
-- 6. Audit-table additions (W4-3, F10). booking_events keeps its rows; only the added column and index go.
drop index private.booking_events_booking_idx;
alter table private.booking_events drop column db_user;
-- 7. Reference data and constants.
drop table public.service_areas;
drop function private.provider_rules();
commit;
```
Also revert the 09 test file, the 06 catch-all numbers and the fixture edits in 02, 03 and 05 (§11.2). `private.booking_events` keeps the history (assignment rows have no foreign key), so dropping the two timestamp columns loses only derived data.
