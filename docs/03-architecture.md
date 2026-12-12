# 03 — Architecture: Static Netlify Site + Netlify Functions + Supabase

> Research date: 2026-12-08. Sources are at the bottom. Decisions: D1–D10 in [decisions.md](decisions.md); the no-secret-key choice is explained in [ADR 0001](adr/0001-no-supabase-secret-key.md), the Stripe webhook in [ADR 0002](adr/0002-stripe-webhook-verification.md). Security rules this design follows: [06-security.md](06-security.md). Build order: [07-build-plan.md](07-build-plan.md).
> Owners: §2 is `supabase-integration-expert` (Rowan) and `supabase-auth-engineer` (Vera); every other section is `software-architect` (Lloyd).

## 1. Overview

```mermaid
flowchart LR
  subgraph Browser["Phone / desktop browser (installed PWA)"]
    App["Static app: HTML/CSS/JS, service worker, manifest"]
    Auth["src/auth/: supabase-js client<br/>URL + PUBLISHABLE key, PKCE"]
  end
  subgraph Netlify["Netlify (Free plan)"]
    CDN["CDN: static files from dist/"]
    Fn["Functions /api/*<br/>publishable key + caller's Bearer token<br/>Stripe, Anthropic, GitHub secrets (Functions scope)"]
    Blobs[("Blobs: rate limits, jobs,<br/>proposals, audit, console flags")]
  end
  subgraph Supabase["Supabase (Free plan)"]
    GoTrue["Auth (email + password, Google)"]
    PG[("Postgres + RLS<br/>security definer RPCs<br/>Vault: STRIPE_DB_SECRET")]
    Store["Storage + Realtime (RLS)"]
  end
  Stripe["Stripe"]
  Claude["Claude API"]
  GH["GitHub main"]

  App --> CDN
  Auth -- "sign up / log in / refresh / Google PKCE" --> GoTrue
  Auth -- "REST as anon or authenticated" --> PG
  Auth --> Store
  App -- "fetch /api/* with Authorization: Bearer" --> Fn
  Fn -- "same publishable key + same Bearer token (acts as the user)" --> PG
  Fn -- "getUser() for super_admin routes" --> GoTrue
  Fn --> Blobs
  Fn --> Stripe
  Fn --> Claude
  Fn -- "Approve: one atomic commit" --> GH
  GH -- "push to main" --> CDN
  Stripe -- "signed webhook" --> Fn
  Fn -- "webhook only: anon + HMAC, apply_stripe_event (ADR 0002)" --> PG
```

**There is no Supabase secret key and no `service_role` anywhere** (D6): not in the browser, not in Functions, not in env vars. A Netlify Function has exactly the database power of the person who called it, never more.

**Rule of thumb:**
- The browser talks to Supabase **directly** for anything RLS can protect: sign-in, a user's own profile, properties, reading their bookings, reviews, messages, photos.
- It talks to **Netlify Functions** for anything that needs a third-party secret (Stripe, Claude, GitHub) or a trusted order of steps across systems (create a booking **and** a Stripe intent, Approve a commit).
- **Money, status and trust columns are written only by narrow `security definer` RPCs** in Postgres, which check `auth.uid()` and the role themselves. A Function calls them with the caller's token; it cannot write those columns any other way. This is what makes prices and roles unforgeable even though the browser holds the same key as the Functions.

## 2. Supabase (Free plan)

### Keys
- **Publishable key (`sb_publishable_...`)** is the only Supabase key in the project, in the browser **and** in Netlify Functions. It maps to the Postgres role `anon` (signed out) or `authenticated` (signed in), so **RLS decides what it can reach** [P1].
- **There is no secret key and no `service_role` anywhere (D6).** Each function builds a client per request from `SUPABASE_URL`, the publishable key and the caller's `Authorization: Bearer <access_token>`, so it runs as the user under RLS.
- Supabase is **deprecating the legacy `anon` / `service_role` JWT keys in early 2027**, so use the new key types from day one [P1].
- Postgres checks **grants before RLS**. A missing grant gives a permission error; a policy that matches no rows gives an empty result. Over REST, a blocked `PATCH` returns `200` with `[]`, and a missing grant returns `401` with code `42501` [P1].

### Free plan limits to design around [P2][P3]
- 500 MB database per project, 1 GB file storage, 5 GB egress, 50,000 monthly active users, 2 active projects.
- **Projects pause after 1 week of inactivity.** A paused project does not wake up on the next request. Mitigations:
  - A Netlify **scheduled function** that makes a small real query daily.
  - Moving to Pro ($25/mo) before taking paying customers.
- No automatic backups on Free. Schedule a `pg_dump` (for example, a GitHub Action) to private storage.

### Auth (D7)
- **Methods:** email + password (sign up, log in, log out, forgot with `resetPasswordForEmail`, reset with `updateUser`) and **Continue with Google** (`signInWithOAuth({ provider: 'google' })`, PKCE flow). Phone OTP comes later (it needs an SMS provider).
- **Email confirmation is on.** A new account cannot sign in until the user confirms the email.
- **Custom SMTP is required.** The default Supabase SMTP sends only to project team members, so real users would never get confirmation or reset emails. Set up a transactional provider before launch. Leaked-password protection is Pro plan only.
- **Redirect URL allow-list** (Auth → URL Configuration) on the **production** project (06 §4, finding F1):
  - Site URL: `https://<prod>`.
  - Redirect URLs, exactly two entries: `https://<prod>/auth/callback` and `https://<prod>/auth/reset`. No wildcard, no query string, nothing else.
  - Deploy previews and local development never point at the production project. They use the **separate preview Supabase project** (test data only), which has its own redirect list. Netlify's deploy-preview and branch contexts set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` to that project, and their CSP `connect-src` names that project's host (§3, the `netlify.toml` notes).
  - Redirect URLs carry no `next` or other data. Where to go after sign-in is kept in `sessionStorage` (§5.1).
- **Roles** live in `public.profiles.role` and are never read from `user_metadata` (users can edit it). Only the project lead sets a role, in the Supabase dashboard SQL editor, never through the API.

### Core schema (first draft)

The `profiles` table, its grants and the signup trigger match `knowledge/supabase-auth-engineer/examples/01-profiles-auth.sql` exactly. On 2026-12-08, all the SQL in this section (tables, grants, policies, triggers) was run against Postgres 16 with that folder's Supabase shim, and 29 plain-SQL checks passed. They cover the cases in the test block below, plus the `pros` column grants, the `properties` ownership checks and the slot index. pgTAP itself was not run, because it is not installed here.

```sql
-- role: user | pro | host | super_admin. Granted only by the lead (dashboard SQL editor).
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  role         text not null default 'user' check (role in ('user', 'pro', 'host', 'super_admin')),
  display_name text check (char_length(display_name) <= 80),
  locale       text not null default 'en' check (locale in ('en', 'es')),
  created_at   timestamptz not null default now()
);
-- No phone column: it is added by the feature that needs it (SMS sign-in or job alerts), with its own review.

create table public.pros (
  id                      uuid primary key references public.profiles (id) on delete cascade,
  bio                     text check (char_length(bio) <= 2000),
  service_zips            text[] not null default '{}' check (cardinality(service_zips) <= 50),
  hourly_floor_cents      int check (hourly_floor_cents >= 0),
  rating                  numeric(3,2) not null default 0,                 -- trust: no client write grant
  background_check_status text not null default 'pending'
    check (background_check_status in ('pending', 'passed', 'failed')),     -- trust: no client grant at all
  stripe_account_id       text,                                            -- trust: no client grant at all
  active                  boolean not null default false,                  -- trust: set by the lead or a super_admin RPC
  created_at              timestamptz not null default now()
);

-- Reference prices (03 §5.3). The column shape is a placeholder: Marco and Penny own the pricing model.
create table public.service_prices (
  code        text primary key check (code ~ '^[a-z0-9_]{1,40}$'),
  kind        text not null check (kind in ('service', 'addon')),
  price_cents int  not null check (price_cents >= 0),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.properties (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  kind         text check (kind in ('home', 'str', 'rental', 'investment')),
  address_line text, zip text, beds int, baths numeric, sq_ft int,
  ical_url     text,
  access_notes text,           -- the assigned pro reads it only through an RPC in the job window, never by a grant
  created_at   timestamptz not null default now()
);

create table public.bookings (
  id                    uuid primary key default gen_random_uuid(),
  customer_id           uuid not null references public.profiles (id),
  pro_id                uuid references public.pros (id),
  property_id           uuid not null references public.properties (id),
  service               text not null references public.service_prices (code),
  addons                text[] not null default '{}' check (cardinality(addons) <= 10),
  scheduled_at          timestamptz not null,
  status                text not null default 'requested'
    check (status in ('requested', 'accepted', 'in_progress', 'completed', 'cancelled', 'disputed', 'expired')),
  price_cents           int not null check (price_cents >= 0),        -- money: set only by create_booking
  booking_fee_cents     int not null check (booking_fee_cents >= 0),
  commission_cents      int not null check (commission_cents >= 0),
  stripe_payment_intent text,
  payment_secured_at    timestamptz,  -- set only by apply_stripe_event (Penny); null = unpaid (§5.3 limits)
  created_at            timestamptz not null default now()
);

create table public.reviews (
  booking_id uuid primary key references public.bookings (id),
  rating     int not null check (rating between 1 and 5),
  body       text check (char_length(body) <= 2000),
  created_at timestamptz not null default now()
);

create index on public.properties (owner_id);
create index on public.bookings (customer_id);
create index on public.bookings (pro_id);
create index on public.bookings (property_id);
-- One live booking per property and time. Cancelled and expired rows release the slot (§5.3).
create unique index bookings_one_live_booking_per_slot on public.bookings (property_id, scheduled_at)
  where status not in ('cancelled', 'expired');

alter table public.profiles       enable row level security;
alter table public.pros           enable row level security;
alter table public.service_prices enable row level security;
alter table public.properties     enable row level security;
alter table public.bookings       enable row level security;
alter table public.reviews        enable row level security;
```

#### Grants: revoke everything, then grant only what is needed
Supabase grants every privilege on new `public` tables to `anon` and `authenticated` by default. RLS is then the only wall, and a policy written for one action can silently open another. So **every table starts with `revoke all`**, and the grants below are the complete list. Postgres checks grants before RLS, so a missing grant is a hard `42501`, whatever the policies say.

```sql
revoke all on public.profiles, public.pros, public.service_prices,
              public.properties, public.bookings, public.reviews
  from anon, authenticated;

-- profiles: read own row; edit two harmless columns. No insert (the trigger creates rows), no delete
-- (cascade from auth.users), and never role.
grant select on public.profiles to authenticated;
grant update (display_name, locale) on public.profiles to authenticated;

-- pros: the public sees the public columns only. stripe_account_id and background_check_status have no client
-- grant at all, so `select *` fails (42501): clients name the columns. A pro reads their own private fields
-- through a narrow RPC (Penny, Rowan). A pro edits bio and service area; rating, active and money columns
-- change only through RPCs.
grant select (id, bio, service_zips, hourly_floor_cents, rating, active) on public.pros to anon, authenticated;
grant update (bio, service_zips) on public.pros to authenticated;

-- service_prices: public reference data; written only by migrations.
grant select on public.service_prices to anon, authenticated;

-- properties: the owner manages their own rows; owner_id is set by default and never updated.
grant select, insert, delete on public.properties to authenticated;
grant update (kind, address_line, zip, beds, baths, sq_ft, ical_url, access_notes) on public.properties to authenticated;

-- bookings: read only. Created and moved between statuses only by security definer RPCs (§5.3).
grant select on public.bookings to authenticated;

-- reviews: read only. Written by a future submit_review RPC that also updates pros.rating (Rowan).
grant select on public.reviews to authenticated;
```

#### Policies (one per action and role)
```sql
create policy "profiles: read own row" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "profiles: update own row" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "pros: public reads active pros" on public.pros
  for select to anon, authenticated using (active);
create policy "pros: a pro reads own row" on public.pros
  for select to authenticated using (id = (select auth.uid()));
create policy "pros: a pro updates own row" on public.pros
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "service_prices: read active rows" on public.service_prices
  for select to anon, authenticated using (active);

create policy "properties: owner reads" on public.properties
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "properties: owner inserts" on public.properties
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "properties: owner updates" on public.properties
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "properties: owner deletes" on public.properties
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy "bookings: parties read" on public.bookings
  for select to authenticated using ((select auth.uid()) in (customer_id, pro_id));

create policy "reviews: booking parties read" on public.reviews
  for select to authenticated using (exists (
    select 1 from public.bookings b
    where b.id = booking_id and (select auth.uid()) in (b.customer_id, b.pro_id)));
```

Public review display (for example, on a pro's page) is not designed yet. When it is, it uses a `security_invoker` view or an RPC that exposes only `pro_id`, `rating`, `body` and `created_at`, never a wider grant on `reviews` or `bookings` (Rowan, Marco).

**Removed:** the earlier "update own profile" policy with a table-wide update grant. It let any user set their own `role` (rated Critical by Argus). The `full_name`, `phone` and `preferred_lang` columns are gone too (Argus ruling 2): `display_name` and `locale` replace them, and phone waits for a feature that needs it. Also removed: the `for all` policy on `properties`, now one policy per action, and the default grants on `pros`, which exposed `stripe_account_id` to `anon` (finding M2).

#### Provider model and booking expiry (migrations `20261210100300` and `20261210100400`; decided: D11 and D12, 2026-12-10)

The schema above is the base. Two migrations change it; the SQL is the source of truth, and the reasons are in [booking-expiry.md](specs/booking-expiry.md) (D11) and [ADR 0003](adr/0003-provider-model.md) §4, §5 and §12 (D12). The lead approved both on 2026-12-10. They are in the repository but not yet applied to a live project, so the live schema is the base above until they are.

| Object | Change |
|---|---|
| `private.feature_flags`, `private.feature_flag_changes`, `private.booking_rules()`, `public.payments_enabled()` | New (D11): the payments switch, its audit and the cap and hold numbers (10 open while off, 3 unpaid while on, 30-minute hold) |
| `public.service_areas` | New: served ZIPs (`zip`, `county`, `city`), public read, written by migrations only. **Seed is provisional (8 ZIPs); the full list is a launch blocker** (ADR 0003 §12.2 F2) |
| `public.pros` | New columns `public_name`, `languages`, `years_experience`, `reviews_count`, `jobs_completed`, `accepting_jobs`; constraint "active needs a passed check" (R3); `hourly_floor_cents` **leaves the public select list**; public columns are `id, public_name, bio, service_zips, rating, reviews_count, jobs_completed, languages, years_experience, active`; a pro updates `public_name, bio, service_zips, languages, years_experience, accepting_jobs`; a customer reads the pro on their own booking; ZIPs must be in `service_areas` (trigger) |
| `public.pro_services`, `public.pro_availability`, `public.pro_applications` | New, RLS on, own rows only; availability is never readable by anyone but its pro (T7); applications have no update grant |
| `public.bookings` | New columns `pro_assigned_at` and `pro_declined_at` (no client write); trigger `private.check_booking_pro()` applies the trust rules to every change of `pro_id`, the lead's SQL included |
| RPCs | New: `list_available_pros`, `assign_pro`, `unassign_pro`, `my_jobs`, `get_job_access`, `complete_job`, `release_job`, `my_pro_status`; replaced with the same signature: `create_booking` (D11), `accept_job`, `start_job`. `public.pro_block_reason` has no client execute |
| `private` helpers | `provider_rules()` (the provider constants), `assert_active_pro(uuid)` (B8), `rate_limit_hit(uuid)` with its table `private.rate_counters` (60 an hour, 300 a day, one budget shared by `list_available_pros`, `assign_pro` and `unassign_pro`), and the triggers `check_pro_zips`, `check_pro_availability`, `check_pro_application`, `check_booking_pro` |

#### Signup trigger (creates the profile)
`private.handle_new_user()` is one of the **trigger-only functions** in the non-exposed `private` schema (D6, clarified). The others are the role guard and the role audit below. The trigger:
- inserts the `id`;
- copies a `display_name` from `full_name` or `name` in the metadata, cut to 80 characters (empty becomes `null`);
- sets `locale` to `'es'` only if the metadata says exactly `'es'`, otherwise `'en'`;
- **never copies a role.** `role` always comes from the column default (`'user'`), whatever `raw_user_meta_data` or `raw_app_meta_data` say. Users control their metadata.

```sql
create schema private;   -- NOT in the API's exposed schemas
revoke all on schema private from public, anon, authenticated;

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
```

#### Role guard trigger and `private.role_changes` audit (06 §3)
These are layer 2 of the three role protections in 06 §3. They ship in **phase 1** of [07-build-plan.md](07-build-plan.md), in the same migration as `profiles`.
- **Guard:** a role change (or an insert with a role other than `user`) is refused while the request carries JWT claims. API requests (PostgREST, Realtime, Storage) always carry claims; the dashboard SQL editor does not. This also stops a future `security definer` function that sets a role by mistake, because the function still runs inside the caller's request.
- **Audit:** every real role change writes one row to `private.role_changes`. Only the lead can read it, in the SQL editor.

```sql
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
```

**Guidelines:**
- Columns with money or trust signals (`price_cents`, `booking_fee_cents`, `commission_cents`, `status`, `payment_secured_at`, `rating`, `active`, `background_check_status`, `stripe_account_id`, `role`) are written **only** by `security definer` RPCs (or, for `role`, by the lead in the dashboard). No client policy or column grant covers them (D6).
- Every such RPC: `revoke execute ... from public, anon`; check `auth.uid()` and the caller's role inside; `set search_path = ''`; schema-qualify every name. Functions call it with the caller's own token.
- Wrap `auth.uid()` in `select` inside policies (better performance), and index columns used in policies.
- Write RLS tests (see [05-testing-accessibility.md](05-testing-accessibility.md)).
- **Storage:** a private bucket `job-photos/{booking_id}/...`. A policy lets the assigned pro upload and both parties read.

#### `profiles` tests (pgTAP-style)
Run as each role with `set local role` plus `set local request.jwt.claims`. The plain-SQL form of each case was run against Postgres 16 with the Supabase shim; the pgTAP wrapper itself was not run (pgTAP is not installed here).

```sql
begin;
select plan(14);
-- fixtures: two users; the trigger creates their profiles
insert into auth.users (id, raw_user_meta_data) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '{"role":"super_admin","full_name":"Mallory","locale":"es"}'),  -- hostile metadata
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', jsonb_build_object('name', repeat('x', 200), 'locale', 'pt'));

select is((select role from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  'user', 'trigger creates the row with role user and ignores metadata role');
select is((select locale from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  'es', 'trigger copies a whitelisted locale');
select is((select char_length(display_name) from public.profiles where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  80, 'trigger caps display_name at 80 characters');
select is((select locale from public.profiles where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  'en', 'an unknown locale falls back to en');

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","role":"authenticated"}';
select is((select count(*) from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 1::bigint,
  'a user reads their own row');
select is((select count(*) from public.profiles where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0::bigint,
  'a user cannot read another user''s row');
select lives_ok($$update public.profiles set display_name = 'Ana', locale = 'es' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$,
  'a user can edit their own display_name and locale');
select throws_ok($$update public.profiles set display_name = repeat('y', 81)$$,
  '23514', null, 'display_name over 80 characters is refused');
select throws_ok($$update public.profiles set role = 'super_admin' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$,
  '42501', null, 'a user cannot change their role (no column grant)');
select throws_ok($$delete from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$,
  '42501', null, 'a user cannot delete their profile');
reset role;
set local role anon;
select throws_ok($$select * from public.profiles$$, '42501', null, 'anon has no access');
reset role;
select is((select role from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  'user', 'role is still user after the attempts');

-- Layer 2: the guard trigger stops a careless security definer function called inside an API request.
create function public.test_oops_set_role(r text) returns void
language plpgsql security definer set search_path = '' as $$
begin update public.profiles set role = r where id = auth.uid(); end $$;
grant execute on function public.test_oops_set_role(text) to authenticated;
set local role authenticated;
select throws_ok($$select public.test_oops_set_role('super_admin')$$,
  '42501', null, 'the guard trigger blocks a role change made through an RPC');
reset role;
set local request.jwt.claims = '';   -- the SQL editor: no claims

-- The lead's change in the SQL editor is allowed and audited.
update public.profiles set role = 'pro' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
select is((select count(*) from private.role_changes
           where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and old_role = 'user' and new_role = 'pro'),
  1::bigint, 'a role change from the SQL editor writes one audit row');
select * from finish();
rollback;
```

Notes for the tests:
- Updating another user's row is not an error: RLS hides it, so it touches 0 rows. Over REST that is `200` with `[]`. Assert on the row count, not on an error.
- Changing `role` is an error (`42501`) because the column has no update grant. Over REST it surfaces as a PostgREST error carrying `42501` (not verified here), not an empty `200`.

## 3. Netlify

**Plan: Free** (decision D3 in [decisions.md](decisions.md)). Background functions are included. There are 2 code-based rate-limit rules per project, and 300 credits a month with a hard limit: when they run out, the site pauses. Keep production deploys few and batched, and skip builds for changes that do not ship (see the `ignore` rule below).

### Functions and their limits [N1][N2][N3]

| Type | Limit | Use in CleanConnect |
|---|---|---|
| Synchronous function | **60 s** execution limit (not configurable) | Quotes, creating a booking, Stripe calls, the console router |
| Streaming response | **60 s** execution limit, **20 MB** response | Agent chat (token streaming) |
| **Background function** (file name ends in `-background`) | **15 min**; the caller gets an immediate `202` | Long agent jobs; later, bulk iCal sync |
| Scheduled function (cron) | **30 s**, runs on published deploys only | Supabase keep-alive; later, reminders and nightly sync |

Use the modern function signature: `export default async (req: Request, context: Context) => Response`, with `export const config = { path: "/api/..." }` [N4].

### Environment variables [N5][N6]

Names come from [`.env.example`](../.env.example), which lists names only. Values are set in the Netlify UI or CLI, never in `netlify.toml`, the repo or the bundle.

**Forbidden (D6): `SUPABASE_SECRET_KEY`, or any other Supabase key that bypasses RLS.** It must not exist in Netlify, the repo, CI or a developer's `.env`. The CI secret scan (§4) fails on any secret-key value anywhere, and on that variable name outside the paths that only forbid it.

| Name | Reaches the browser? | Netlify scopes | Contexts | Secret |
|---|---|---|---|---|
| `SUPABASE_URL` | **Yes** (build allow-list) | Builds, Functions | All; previews point at the separate preview project (06 §4) | No |
| `SUPABASE_PUBLISHABLE_KEY` | **Yes** (build allow-list) | Builds, Functions | All; one per project | No |
| `STRIPE_PUBLISHABLE_KEY` | **Yes** (build allow-list) | Builds | All; `pk_live_` in Production, `pk_test_` elsewhere | No |
| `VAPID_PUBLIC_KEY` | **Yes** (build allow-list) | Builds, Functions | All | No |
| `STRIPE_SECRET_KEY` | No | Functions | All; live key in Production only | Yes |
| `STRIPE_WEBHOOK_SECRET` | No | Functions | All; one per endpoint and mode. Netlify only, never in Vault (D9) | Yes |
| `STRIPE_RESTRICTED_KEY` | No | Functions | All; restricted key with **Read** on Payment Intents, Disputes and Connected accounts only, used only by the two webhook functions to re-fetch objects (ADR 0002 §8); live key in Production only | Yes |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | No | Functions | All; signing secret of the **Connected accounts** endpoint (`/api/stripe-webhook-connect`, `account.updated` only); one per mode. Netlify only (D9) | Yes |
| `STRIPE_DB_SECRET` | No | Functions | All; also in Supabase Vault as `stripe_db_secret` of the matching project. HMAC key for `apply_stripe_event` (webhooks) and `attach_payment` (`bookings-create`), 64 lowercase hex characters decoded to 32 bytes; **not** a Stripe secret; different values for production and preview (ADR 0002) | Yes |
| `ANTHROPIC_API_KEY` | No | Functions | **Production only** | Yes |
| `GITHUB_TOKEN`, `GITHUB_REPO` | No | Functions | **Production only** | Token: yes |
| `CONSOLE_PASSWORD_HASH`, `CONSOLE_COOKIE_SECRET` | No | Functions | **Production only**. `CONSOLE_COOKIE_SECRET` signs the `__Host-cc_console` cookie and the CSRF token; unset or shorter than 32 bytes turns the whole console off (`503 disabled`). `CONSOLE_PASSWORD_HASH` is **not read since D15** (no console password); the lead may delete it, and it is set again only if the console password is restored (D15 restore steps). (Earlier drafts called the cookie secret `CONSOLE_SESSION_SECRET`; the code reads only `CONSOLE_COOKIE_SECRET`, the name in `.env.example`) | Yes |
| `CONSOLE_ENABLED` | No | Functions | **Production only** | No |
| `JOB_SIGNING_SECRET` | No | Functions | **Production only** | Yes |
| `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | No | Functions | **Production only** | Private key: yes |
| `ALERT_WEBHOOK_URL` (optional) | No | Functions | **Production only** | Yes |

`STRIPE_RESTRICTED_KEY`, `STRIPE_DB_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET` are in `.env.example` (names only, D9). Not there yet: `JOB_DB_SECRET` (06 §11.3), which is added only when the first scheduled **data** job is approved by the lead; the keep-alive does not need it.

**Decision: the build allow-list (pending `security-expert` review).**
- The build exposes **exactly four** values to the browser bundle: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `STRIPE_PUBLISHABLE_KEY`, `VAPID_PUBLIC_KEY`. All four are public by design: Stripe.js needs the publishable key, and `PushManager.subscribe()` needs the VAPID public key.
- Mechanism: `vite.config.*` reads those four names **by name** and inlines them with `define`. Do not use a `VITE_` prefix or `envPrefix`, which would expose any future variable that happens to match the prefix. A new browser value needs a change to this list, which is a denied path for the Agent Console, plus an Argus review.
- Why not a `/api/config` function: inlining costs nothing per request; a function would spend invocations on every page load.
- Defence in depth: the CI secret scan (§4) covers `dist/` as well as the repository. Secrets never get the **Builds** scope, so the build cannot read them even by mistake.

### Netlify Blobs [N7]
- A key-value store you can use from functions with no setup: `getStore(name)`. Objects can be up to 5 GB and keys up to 600 bytes.
- The default is **eventual consistency**: updates reach every edge within 60 s. Use **`consistency: "strong"`** for job status, rate-limit counters, approvals, console sessions and the kill-switch flag, where a stale read is a bug.
- Stores: `rate-limits`, `agent-jobs`, `proposals`, `console-sessions` (revoked `sid`s), `console-flags` (kill switch), `audit`, `budgets` (deploys and tokens). Never user personal data.

### Deploys
- **Continuous deployment:** every push to `main` builds and deploys production. Deploy previews cost credits too; use them on purpose.
- **Build hooks:** a secret URL; `POST` to it triggers a build [N8]. Keep one as a fallback for the Agent Console (see [04](04-agent-console.md)).
- **Ignore rule (exclusion form).** Skip the build when a push changes only files that do not ship. Use the **exclusion** form, so anything new (root `*.html`, `vite.config.*`, `netlify.toml`, `_headers`, `styles/`) builds by default. An include-list such as `src/ public/ netlify/ package.json` (the netlify-engineer knowledge example) silently skips real changes to root `*.html`, `styles/` and config files.
  ```
  ignore = "git diff --quiet $CACHED_COMMIT_REF $COMMIT_REF -- . ':(exclude)docs' ':(exclude)knowledge' ':(exclude).claude' ':(exclude)CLAUDE.md' ':(exclude)README.md' ':(exclude).env.example' ':(exclude)tests' ':(exclude)supabase'"
  ```
  - Exit code 0 (no shipped file changed) skips the build.
  - `supabase/` is excluded because migrations are applied to the database, not deployed by Netlify. `tests/` run in CI, not on the CDN.
  - Owner: `netlify-engineer` (Nell). The knowledge example needs the same fix (`agent-builder`).

### `netlify.toml` (sketch)

```toml
[build]
  command = "npm run build"        # builds the static site and agents.json
  publish = "dist"
  ignore = "git diff --quiet $CACHED_COMMIT_REF $COMMIT_REF -- . ':(exclude)docs' ':(exclude)knowledge' ':(exclude).claude' ':(exclude)CLAUDE.md' ':(exclude)README.md' ':(exclude).env.example' ':(exclude)tests' ':(exclude)supabase'"

[functions]
  directory = "netlify/functions"
  node_bundler = "esbuild"

[[headers]]
  for = "/*"
  [headers.values]
    # connect-src names OUR project host only, never *.supabase.co (06 §10)
    Content-Security-Policy = "default-src 'self'; script-src 'self' https://js.stripe.com https://challenges.cloudflare.com; frame-src https://js.stripe.com https://challenges.cloudflare.com; connect-src 'self' https://<project-ref>.supabase.co wss://<project-ref>.supabase.co https://api.stripe.com; img-src 'self' data: blob: https://<project-ref>.supabase.co; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    Referrer-Policy = "strict-origin-when-cross-origin"
    X-Content-Type-Options = "nosniff"
    Permissions-Policy = "geolocation=(self), camera=(self)"

[[headers]]
  for = "/auth/*"
  [headers.values]
    Referrer-Policy = "no-referrer"   # reset and OAuth codes must not leak (06 §6)

[[headers]]
  for = "/manifest.webmanifest"
  [headers.values]
    Content-Type = "application/manifest+json"

[[headers]]
  for = "/console/*"
  [headers.values]
    X-Robots-Tag = "noindex, nofollow"
    Cache-Control = "no-store"
    # tighter CSP for the console: no Stripe, no Turnstile, frame-src 'none' (06 §10); Nell writes it
```

**CSP per context.** Each context's `connect-src` and `img-src` name exactly **one** Supabase host, the project that context uses. Production names the production project. The deploy-preview, branch-deploy and local (`netlify dev`) contexts name the **preview** project, whose URL and publishable key are set for those contexts (§2, Auth). Never list both hosts, and never use `*.supabase.co`. Nell decides the mechanism: a per-context `_headers` file generated at build time, or a placeholder replaced in the build.

## 4. Repository layout and function inventory

### Layout (proposed)

```
/
├── index.html, book.html, account.html, console.html, auth/ (callback, reset, sign-in pages)
├── src/
│   ├── auth/            # the ONLY place that creates the Supabase client (flowType, storage); console-denied
│   ├── console/         # Agent Console UI; console-denied
│   ├── i18n/en.json, es.json
│   └── ...              # page modules
├── styles/, public/ (manifest.webmanifest, sw.js, icons/, offline.html)
├── netlify/functions/
│   ├── _lib/            # guard.ts, http.ts, ratelimit.ts
│   │   └── console/     # agents, audit, budget, claude, common, cookie, diff, github, models, paths, proposals (.ts)
│   ├── quote.ts                     # public, Blobs-throttled
│   ├── bookings-create.ts           # requireUser → create_booking RPC → Stripe
│   ├── bookings-cancel.ts           # requireUser → cancel RPC → Stripe (Penny)
│   ├── stripe-webhook.ts            # exception: Stripe signature
│   ├── stripe-webhook-connect.ts    # exception: Stripe signature (Connect, account.updated only)
│   ├── keepalive.ts                 # scheduled; exception: no user
│   ├── agent-chat.ts                # streaming; super_admin + console cookie; Netlify rule 1
│   ├── console.ts                   # router /api/console/:action; super_admin + cookie; Netlify rule 2
│   └── agent-job-background.ts      # background; HMAC-signed trigger from console.ts
├── supabase/migrations/*.sql, supabase/tests/*.sql
├── scripts/build-agents-json.mjs
├── tests/ (unit, functions, e2e)
├── .claude/, knowledge/             # agent team; never shipped
└── docs/
```

### CI secret scan

Owner: `qa-engineer` (Tessa) builds it; `security-expert` (Argus) signs off on the patterns. It runs on every push, over **every tracked file** in the repository and over the built `dist/`. It has two rules.

**Rule 1: secret value shapes, everywhere, with no path exceptions.** The build fails if any file, including docs, agent files and knowledge, contains:

| Shape | What it is |
|---|---|
| `sb_secret_` followed by key characters | Supabase secret key (forbidden by D6) |
| `sk-ant-` | Anthropic API key |
| `github_pat_`, `ghp_` | GitHub tokens |
| `sk_live_`, `sk_test_`, `rk_live_` | Stripe secret and restricted keys |
| `whsec_` | Stripe webhook signing secret |
| `-----BEGIN ... PRIVATE KEY-----` | PEM private key |
| JWT-like: three base64url parts, the first two starting with `eyJ` | Supabase legacy keys, access tokens, any signed token |

- Each pattern requires the prefix **followed by key characters** (for example `sk_live_[A-Za-z0-9]{16,}`), so docs that name the bare prefix, as this one does, do not trip it. QA sets the exact lengths.
- A test that needs a JWT-shaped value builds it at run time (for example, by signing a throwaway token in the test). It never commits one.

**Rule 2: the forbidden variable name.** The build fails on the bare name `SUPABASE_SECRET_KEY` (and `SUPABASE_SERVICE_ROLE_KEY`) **outside this allow-list**, where the name appears only to forbid it:
- `docs/**`
- `.claude/**`
- `knowledge/**`
- `CLAUDE.md`
- comment lines (starting with `#`) in `.env.example`

Application code and tests under `src/`, `netlify/`, `tests/` or `scripts/` are **not** on the list. A runtime check that refuses to start when such a key is present (like `readConfig` in `knowledge/supabase-auth-engineer/examples/02-function-guard.mjs`) matches the name with a pattern, for example `/^SUPABASE_(SECRET|SERVICE_ROLE)/`, so it does not need the literal name.

### Function inventory

The top-level files in `netlify/functions/` may only be the files named in this table: `quote.ts`, `bookings-create.ts`, `bookings-cancel.ts`, `stripe-webhook.ts`, `stripe-webhook-connect.ts`, `agent-chat.ts`, `console.ts`, `agent-job-background.ts` and `keepalive.ts`. Today only the three console files (`agent-chat.ts`, `console.ts`, `agent-job-background.ts`) exist; the rest are planned. `tests/unit/function-inventory.ts` is the same allow-list; adding a function means adding a row in both places.

Every route runs the guard in §5.2 unless the **Auth** column says otherwise. Bodies are JSON, read through `readJsonBody` in `_lib/http.ts` (size-capped, `Content-Type: application/json` required; see `400` and `413` in the error table) and validated with a schema before use. Money is integer cents.

| Route | File (type) | Auth | Rate limit | Request | Success response |
|---|---|---|---|---|---|
| `POST /api/quote` | `quote.ts` (sync) | **None (public).** No sign-in (spec §3.1) | Blobs `rate-limits`: 20 per 10 min and 200 per day per hashed IP | `{ service, zip, beds, baths, addons: string[] }`, with at most **10** unique add-on codes | `200 { price_cents, booking_fee_cents, total_cents, currency: "usd", price_version }` |
| `POST /api/bookings-create` | `bookings-create.ts` (sync) | `requireUser` (getClaims) | Blobs: 10 per hour per user. **SQL (D11, `private.booking_rules()`):** while payments are off, at most **10** open bookings per user (`requested` plus `accepted` with a future date); while payments are on, at most **3** open unpaid `requested` bookings; then `open_booking_limit` (§5.3) | `{ property_id, service, scheduled_at, addons: string[], draft_id }`, with at most **10** unique add-on codes | `201 { booking_id, status: "requested", price_cents, booking_fee_cents, total_cents, stripe: {...} }` (the Stripe part is Penny's) |
| `POST /api/bookings-cancel` | `bookings-cancel.ts` (sync) | `requireUser` (getClaims) | Blobs: 10 per hour per user | `{ booking_id }` | `200 { booking_id, status: "cancelled", charge_cents }` (Penny) |
| `POST /api/stripe-webhook` | `stripe-webhook.ts` (sync) | **Exception:** Stripe signature verified in the function (`constructEvent`, 300 s), then the HMAC-checked RPC (§5.5, ADR 0002). Uses `STRIPE_WEBHOOK_SECRET`, `STRIPE_RESTRICTED_KEY`, `STRIPE_DB_SECRET` | None (Stripe is the caller) | Raw body, **at most 64 KB** (bytes counted from the stream, before any HMAC work; larger → `413 payload_too_large`), + `Stripe-Signature` | `200 { received: true }` only after the RPC commits (or for an ignored type). Errors: `400 invalid_signature`; `500 internal` and `503 retry_later` make Stripe retry |
| `POST /api/stripe-webhook-connect` | `stripe-webhook-connect.ts` (sync) | **Exception:** same as `stripe-webhook`, for the Connected-accounts endpoint; accepts only `account.updated`. Uses `STRIPE_CONNECT_WEBHOOK_SECRET`, `STRIPE_RESTRICTED_KEY`, `STRIPE_DB_SECRET` (ADR 0002 §8) | None (Stripe is the caller) | Same as above | Same as above |
| `POST /api/agent-chat` | `agent-chat.ts` (streaming) | `requireUser` (**getUser**) + `requireRole('super_admin')` (role read fresh; no `aal2`, D14) + console cookie + `X-Console-CSRF` + `Origin` (CL-5) | **Netlify rule 1: 10 per 60 s** per IP+domain; Blobs: 30 per hour per user, daily token budget | `{ agent, messages[] }` (JSON, at most 96,000 bytes) | `200` `text/event-stream`: `data: {"text":...}` … `data: {"done":true,"stop_reason":...}` |
| `/api/console/:action[/:id]` (`/api/console/:action` and `/api/console/:action/:id`) | `console.ts` (sync router) | `requireUser` (**getUser**) + `requireRole('super_admin')` (role read fresh, including `login`; no `aal2`, D14) + console cookie (except `login`) + **`X-Console-CSRF` on every action after `login`, GET included** (CL-5, W2-2c), plus `Origin` on POST; `login` checks `Origin` and `Sec-Fetch-Site` only | **Netlify rule 2: 30 per 60 s** per IP+domain; Blobs counters per action (below) | See the console actions table | See below |
| (internal) `agent-job-background` | `agent-job-background.ts` (background) | **Exception:** signed trigger that only `console.ts` can mint, after its own full guard: headers `x-job-ts` (Unix seconds) and `x-job-sig` = hex HMAC-SHA256(`JOB_SIGNING_SECRET`, `` `${jobId}.${ts}` ``). The background function: (1) recomputes the HMAC and compares in constant time (`timingSafeEqual`); (2) rejects a `ts` more than **60 s** old, or more than 5 s in the future; (3) reads the job from Blobs `agent-jobs` with `consistency: "strong"` and runs it **only if `status` is `queued`**; (4) flips it to `running` **once**, with a strongly consistent conditional write (`onlyIfMatch` with the ETag it just read). If the write loses the race, it stops. So a replayed or duplicated trigger never runs a job twice | n/a | `{ jobId }` (JSON, at most 1 KB) | `202` (progress in Blobs `agent-jobs`). Netlify answers the caller `202` before the function runs, so the function's own bare statuses (`400` bad body, `401` bad signature, `405`, `409` not `queued` or claim lost, `503` off or not configured; no JSON body) never reach `console.ts`. Failures after the claim show in the job record as `status: "error"` |
| (scheduled `@daily`) | `keepalive.ts` (scheduled) | **Exception:** no user; calls `public.keepalive()` as `anon` (§5.5) | n/a | none | logs ok / fail only |

Planned for the payments phase (Penny designs): pro onboarding (Stripe Account Link), capture after completion, the pre-visit hold. Status changes that need **no** third-party call (pro accepts, pro starts the job) are plain RPC calls from the browser (`accept_job`, `start_job`); they need no function.

**Console actions** (one function, so one Netlify rule covers `login` and Approve; 06 §9.2):

Order on every request (`console.ts`, `_lib/console/runtime.ts`): kill switch (`503 disabled`) → route match (unknown action, a missing or extra `:id`, or an `:id` that is not a UUID: `404 not_found`) → method (`405 method_not_allowed` with `Allow`) → guard (`getUser`, role; 401/403/503) → console cookie (`401 console_session_required`, except `login`) → CSRF (`403 csrf_failed`) → the action's own checks below. The route and method checks run before the guard, so they answer an unauthenticated caller too; they reveal only the action names, which the console page already ships.

**CSRF on every action after `login` (CL-5, W2-2c):** every request with a console session must carry `X-Console-CSRF`, **GET included**; the token is bound to the session `sid`, is returned only by `login` and lives in page memory only. On every method `Sec-Fetch-Site`, when present, must be `same-origin`; POST also needs `Origin` equal to the site (browsers omit `Origin` on a same-origin GET, so GET does not check it). `login` has no token yet: it needs `Origin` equal to the site and `Sec-Fetch-Site` `same-origin` when present. Do not "simplify" the code to skip the header on GET: that reopens W2-2 (06 §22, Z2).

| Action | Method | Console cookie | Extra checks | Request | Response |
|---|---|---|---|---|---|
| `login` | POST | Not yet (this creates it) | `Origin` + `Sec-Fetch-Site` (no `X-Console-CSRF` yet; `login` returns it). **No password (D15):** the cookie is minted once the kill switch, `getUser()` and the fresh role pass; Blobs: 10 logins per 15 min per verified user **and** per hashed IP (`429 rate_limited`, audited `login_rate_limited`; replaces the password-failure counters); audited as `login_ok` | None (no body is read) | `200 { csrf, idle_expires_at, absolute_expires_at }` + `Set-Cookie: __Host-cc_console=...` (the cookie binds the token's `sub` and `session_id`) |
| `logout` | POST | Yes | `X-Console-CSRF` + `Origin` | None (no body is read) | `204`; `sid` added to the revoked list; cookie cleared |
| `session` | GET | Yes | `X-Console-CSRF` | None | `200 { user_id, idle_expires_at, absolute_expires_at, approvals_left_today, approvals_per_day, deploys_this_month, deploy_warn_at, deploy_limit, chat_configured, github_configured, jobs_configured, read_only, budget: { tokens_today, spent_cents_today, daily_budget_cents, daily_token_backstop, estimated_month_cents, blocked_until, daily_resets_at } }` |
| `agents` | GET | Yes | `X-Console-CSRF` | None | `200 { agents: [{ name, description, model, personality, knowledge_files }] }`. `knowledge_files` is a **count** (the number of the agent's knowledge files), never names or text; Argus accepted this fifth key (06 §22, Z2), although 06 A4 lists four |
| `agent-job` | POST | Yes | `X-Console-CSRF` + `Origin`; `503 chat_not_configured`, `github_not_configured` or `jobs_not_configured` first; a `resume_job_id` must be the caller's own job for the same agent (else `404 not_found`) and resumable (else `409 invalid_transition`); Blobs: 10 jobs per America/New_York day; Anthropic budget (`429 budget_reached` / `token_budget_exhausted`); at most **2** jobs queued or running at once (`429 rate_limited`, `Retry-After: 60`) | `{ agent, task, resume_job_id? }` (JSON, at most 16 KB; `task` at most 8,000 characters; no other keys) | `202 { job_id }`. If the background trigger cannot be sent: `503 retry_later` and the job is marked `error` |
| `job/:id` | GET | Yes | `X-Console-CSRF`; only the job's creator (else `404 not_found`) | None | `200 { id, agent, status, events[], proposal_id, error, updated_at, resumable }` (`proposal_id` and `error` are `null` when unset; `status` is `stalled` if running or queued and `updated_at` > 2 min old; a stalled job is resumable and does not count toward the 2 active jobs) |
| `proposal/:id` (proposal-get) | GET | Yes | `X-Console-CSRF` | None | `200 { id, agent, model_id, summary, base_sha, status, content_hash, created_at, commit_sha, commit_url, files: [{ path, action, diff, text }] }` (`diff` is the structured diff, `text` the unified diff as plain text; the UI escapes it; `content_hash` is what Approve sends back) |
| `approve/:id` | POST | Yes | `X-Console-CSRF` + `Origin`; GitHub configured (`503 github_not_configured`); content hash; complete diff; path policy re-checked; stale-base check; Blobs: **5 approvals per day**; deploy counter (warn 15, block 18 per month; only when a path outside `docs/` changes) | `{ content_hash }` (64 lowercase hex characters, the hash the human reviewed; JSON, at most 1 KB) | `200 { commit_sha, commit_url, already_committed, approvals_left_today, deploys_this_month, github_token_expires_soon }` |
| `reject/:id` | POST | Yes | `X-Console-CSRF` + `Origin`; only a `pending` proposal (`409 already_committed` or `invalid_transition` otherwise) | `{ reason? }` (a JSON object is required, `{}` included; at most 4 KB) | `200 { status: "rejected" }` |
| `revert` | POST | Yes | `X-Console-CSRF` + `Origin`; needs GitHub configured; builds a **new** proposal that restores the parent's version of the files of the last console commit (nothing is committed here) | None (no body is read) | `201 { proposal_id }`; the new proposal needs its own Approve (same limits as above). `404 not_found` when there is no console commit; `409 invalid_transition` (`status: "nothing_to_revert"`, or a file that cannot be restored) |

**Proposal source** (`proposals.ts`, CL-13): every stored proposal has `source: { kind, id }`, and `kind` is one of two values only: `job` (`id` = the agent job that produced it) or `revert` (`id` = the proposal being reverted; the record also carries `reverts: { proposal_id, commit_sha }`). Chat has no tools, so it never creates a proposal; any other `kind` is refused when the proposal is prepared.

**Error codes** (every function, body `{ "error": "<code>" }`, never a stack trace or upstream error text):

| Status | Codes | Client does |
|---|---|---|
| 400 | `invalid_input`; `invalid_signature` (Stripe webhook only). `invalid_input` also covers every body that `readJsonBody` (`_lib/http.ts`) refuses before validation: a `Content-Type` that is not `application/json` (`text/plain`, a form post), an empty body, invalid UTF-8 or JSON, or a malformed `Content-Length`. **This differs from 06 C5, which asks for `415`:** the code answers `400`, and Argus accepted it as meeting C5's intent (06 §22.1), because a plain HTML form still cannot reach a console action (it cannot send `X-Console-CSRF`, and `logout` and `revert`, which read no body, still need that header and `Origin`) | Fix the form (field errors come from client-side validation, not from the server message). Webhook: n/a, Stripe is the caller |
| 401 | `no_token`, `invalid_token`, `console_session_required` (+ `WWW-Authenticate: Bearer`) | Refresh the session once and retry once; then sign in again. `console_session_required`: the console page calls `login` once (no user input, D15), then retries |
| 403 | `forbidden`, `csrf_failed` (console and chat: a missing or wrong `X-Console-CSRF`, a missing or wrong `Origin` on POST, or a `Sec-Fetch-Site` other than `same-origin`); `mfa_required` (retired by D14) and `invalid_password` (retired by D15) are returned by no route; both codes stay reserved in case TOTP or the console password is turned back on | Do not retry. `forbidden`/`csrf_failed`: show "You don't have access" (EN/ES) |
| 404 | `not_found` (also returned when RLS hides the row: an RPC or `PATCH` touching 0 rows is not success) | Show not found |
| 409 | `invalid_transition`, `slot_unavailable`, `open_booking_limit`; console: `stale_proposal`, `already_committed`, `proposal_changed`, `path_protected`, `diff_incomplete` | Reload state; for `open_booking_limit`, show "Finish or cancel a pending booking first" (EN/ES). Console codes: see the table below |
| 405 | `method_not_allowed` (+ `Allow: GET` or `Allow: POST`). Console router: the action's method is wrong; checked after the kill switch and the route match, before the guard. `agent-chat`: anything but POST (Netlify already routes only POST to it through `config.method`, so the in-code check is a backstop) | Do not retry: it is a client bug |
| 413 | `payload_too_large`: **any capped body**, not only the webhook. Every JSON body read through `readJsonBody` has a cap (`Content-Length` checked first, then the stream is counted, because a header can lie): default 16 KB; console `approve/:id` 1 KB (`login` reads no body since D15), `reject/:id` 4 KB, `agent-job` 16 KB; `agent-chat` 96,000 bytes. The Stripe webhooks cap the raw body at 64 KB before any HMAC work. The `Content-Type` is checked first, so a non-JSON body is `400` whatever its size | Shorten the request (chat: fewer or shorter messages). Webhook: n/a (Stripe is the caller; the function logs it) |
| 422 | `zip_not_served`, `service_unavailable` | Explain (EN/ES) |
| 429 | `rate_limited`, `approvals_exhausted`, `deploy_budget_blocked`; console: `budget_reached`, `token_budget_exhausted`, `github_rate_limited` (+ `Retry-After`) | Wait |
| 502 | Console only: `github_auth`, `github_unavailable`, `github_not_found`, `commit_failed` (GitHub refused or failed; upstream text is never returned) | Show "GitHub is unavailable"; nothing was committed unless a later Approve returns `already_committed` |
| 503 | `disabled` (kill switch), `auth_unavailable` (Supabase Auth unreachable: fail closed), `retry_later` (Stripe webhook: Stripe or Postgres transient error; any function: a Blobs counter or state write failed or lost its race, fail closed); console: `chat_not_configured`, `github_not_configured`, `jobs_not_configured` | Show "temporarily unavailable". Webhook: Stripe retries |
| 500 | `internal` | Show a generic error; the function logs a request id, never the body or token |

**Console error codes** (Linus; raised as `ConsoleError(status, code)` in `netlify/functions/_lib/console/*.ts`; `_lib/ratelimit.ts` also raises `retry_later` as an `HttpError` from `_lib/http.ts`). Same envelope `{ "error": "<code>" }`. Every 429 carries `Retry-After`; a 503 carries it only when there is a wait to name (`disabled`: 60 s; `retry_later` from the rate limiter, the job trigger or an audit write: 5 s), and the `*_not_configured` codes, `auth_unavailable` and a `retry_later` from a lost Blobs race carry none. `already_committed` and `invalid_transition` may add our own safe fields (`commit_sha`, `commit_url`, or `status`); nothing from GitHub or Anthropic is ever forwarded.

| Code | Status | Raised by | Meaning | Console does |
|---|---|---|---|---|
| `chat_not_configured` | 503 | `claude.ts` | `ANTHROPIC_API_KEY` is not set. No Claude call is made; the rest of the console keeps working | Show "Chat is not configured" (EN/ES); no retry |
| `github_not_configured` | 503 | `github.ts` | `GITHUB_TOKEN` or `GITHUB_REPO` is missing or malformed. Approve and Revert are off; the rest keeps working | Show "GitHub is not configured"; no retry |
| `jobs_not_configured` | 503 | `console.ts` | `JOB_SIGNING_SECRET` is missing or shorter than 32 bytes, so no background-job trigger can be signed. Checked after `chat_not_configured` and `github_not_configured`; `session` reports it as `jobs_configured: false` | Show "Agent jobs are not configured" (EN/ES); no retry |
| ~~`invalid_password`~~ | 403 | (none since D15) | **Retired by D15** (no console password); reserved. If the password is restored (D15 restore steps), it comes back as before: a mismatch with `CONSOLE_PASSWORD_HASH`, counted (5 per 15 min per user and per IP) and audited (`login_fail`) | n/a while retired |
| `github_auth` | 502 | `github.ts` | GitHub answered 401, or 403 without rate-limit headers: the PAT expired, was revoked or lacks a permission | Tell the lead to rotate the PAT (docs/04 §6); no retry |
| `github_rate_limited` | 429 | `github.ts` | GitHub answered 429, or 403 with `x-ratelimit-remaining: 0` or `retry-after`. `Retry-After` is GitHub's, capped at 3600 s | Wait, then Approve again |
| `github_unavailable` | 502 | `github.ts` | Network failure, a 5xx or any other unexpected GitHub answer, or a malformed ref or commit response | Retry later; the proposal stays `pending` |
| `github_not_found` | 502 | `github.ts` | GitHub answered 404 on a call where it was not expected (wrong `GITHUB_REPO`, or a PAT that cannot see the repository) | Check the configuration; no retry |
| `commit_failed` | 502 | `github.ts` | Creating the tree or commit failed (GitHub 409/422 outside the ref update, or no SHA returned). `main` was not moved | Retry later; the proposal stays `pending` |
| `path_protected` | 409 | `github.ts`, `proposals.ts` | A file in the proposal (or in a revert) is on the deny list or outside the allow-list at commit time | Nothing is committed; the proposal becomes `stale` and cannot be approved |
| `proposal_changed` | 409 | `proposals.ts` | The content hash sent with Approve does not match the stored proposal, or the stored record no longer matches its hash | Reload the proposal and review it again; no GitHub call was made |
| `stale_proposal` | 409 | `github.ts`, `proposals.ts` | A target file changed on `main` since the proposal's base (stale-base check), a target is not a regular file, or `main` kept moving after one retry | The proposal becomes `stale`; regenerate it against the latest code |
| `diff_incomplete` | 409 | `proposals.ts` | The stored proposal's diff is missing or was cut short (CL-1), so the human did not see every change. Refused before any GitHub call, audited as `approve_failed`; checked before the day's approval or a deploy slot is taken, so neither is used (Z6) | The proposal cannot be approved; regenerate it (smaller change) |
| `already_committed` | 409 | `proposals.ts` | The proposal is already committed (body has `commit_sha`, `commit_url`), or another request holds the `committing` claim (both `null`) | Reload; show the commit when present. Never approve twice |
| `invalid_transition` | 409 | `proposals.ts`, `github.ts` | The proposal is not `pending` (rejected, stale, …; body may add `status`), the proposal id already exists, or a revert cannot be built (no parent, binary or too-large file) | Reload state |
| `deploy_budget_blocked` | 429 | `deploys.ts` (via `console.ts` `approve`) | This UTC month's console deploys reached the block limit (18; a warning shows from 15). Counted only for proposals that change a path outside `docs/`. No GitHub call, no approval used | Show "Deploy budget reached for this month" (EN/ES); `Retry-After` points to the next UTC month. Docs-only proposals can still be approved |
| `budget_reached` | 429 | `budget.ts` | The Anthropic monthly spend limit was hit (D10.4); the Blobs block flag is set until the next UTC month. Never retried | Show "Monthly AI budget reached"; `Retry-After` points to the month start |
| `token_budget_exhausted` | 429 | `budget.ts` | Today's estimated spend or token backstop is used up | Wait; `Retry-After` points to the next midnight in `America/New_York` |
| `retry_later` | 503 | `common.ts`, `jobs.ts`, `proposals.ts`, `console.ts` (`agent-job`), `_lib/ratelimit.ts` | A strongly consistent Blobs write lost its race too often, or the store failed (fail closed); for `agent-job`, the background trigger could not be sent (the job is marked `error`) | Wait a few seconds (`Retry-After: 5` when the answer carries it) and retry once |
| `agent_busy` | in-band (no HTTP status) | `claude.ts` | Anthropic is overloaded or rate-limited (429 that is not a budget error, 503, 529) | Chat: arrives as `data: {"error":"agent_busy"}` in a `200` stream. Job: `status: "error"` with this code. Try again later |
| `agent_timeout` | in-band (no HTTP status) | `claude.ts` | The chat stream passed its 50 s deadline (inside Netlify's 60 s), or the SDK call timed out | Chat: SSE error event; shorten the request or start a job |
| `agent_error` | in-band (no HTTP status) | `claude.ts` | Any other Claude failure; upstream text is not forwarded | Chat: SSE error event. Job: `status: "error"`. Retry once |
| `disabled` | in-band, jobs only (no HTTP status) | `agent-loop.ts` (`stopDisabledJob`; checked by `agent-job-background.ts` right after the claim and by the loop before every Claude call) | The kill switch (`CONSOLE_ENABLED` or the Blobs flag `console-flags/enabled`) turned off while the job ran. The job stops with its checkpoint saved and a `kill_switch` audit entry (Z1) | Job: `status: "error"`, `resumable: true`; resume it once the console is back on |

`budget_reached` is also sent in-band (`data: {"error":"budget_reached"}`) when Anthropic refuses mid-stream; the flag is then set so the next request gets the `429` before calling Claude.

## 5. Data flows

### 5.1 Auth flows (D7)

All sign-in calls run **in the browser** with supabase-js, so Supabase's per-IP limits count the real user and no function needs a privileged key. The client is created once, in `src/auth/client.ts` (console-denied, 06 §16):

```ts
createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { flowType: "pkce", detectSessionInUrl: false, persistSession: true, autoRefreshToken: true },
});
```

`detectSessionInUrl: false` because the callback pages exchange the code themselves; doing both would spend the single-use code twice. Redirect URLs on the production project are exactly `https://<prod>/auth/callback` and `https://<prod>/auth/reset` (06 §4).

```mermaid
sequenceDiagram
  participant B as Browser (src/auth)
  participant A as Supabase Auth
  participant G as Google
  participant F as Netlify Function
  Note over B,A: Sign up
  B->>A: signUp(email, password, {emailRedirectTo: /auth/callback, captchaToken, data:{locale}})
  A-->>B: user, session = null
  Note over B,A: Confirm email
  A-->>B: email link → Auth verifies → 302 /auth/callback?code=…
  B->>A: exchangeCodeForSession(code), then history.replaceState
  Note over B,G: Continue with Google (PKCE)
  B->>A: signInWithOAuth({provider:'google', redirectTo:/auth/callback})
  A->>G: consent
  G-->>A: callback (Supabase URL only)
  A-->>B: 302 /auth/callback?code=…
  B->>A: exchangeCodeForSession(code)
  Note over B,F: Any /api call
  B->>F: fetch with Authorization: Bearer <access_token>
  F->>A: getClaims (local JWKS) or getUser (super_admin)
```

| Flow | Browser call | Where it lands | Rules |
|---|---|---|---|
| **Sign up** | `signUp({ email, password, options: { emailRedirectTo: origin + "/auth/callback", captchaToken, data: { locale } } })` | "Check your email" screen; `session` is `null` | Never put a role in `data`; the trigger ignores it. Same screen for an existing email (no enumeration). Password: 12+ characters with lower, upper and digit (06 §5). Turnstile token required |
| **Confirm email** | The link goes through Supabase's verify step, then to `/auth/callback?code=…`; the page calls `exchangeCodeForSession(code)` and removes the code with `history.replaceState` | `next` (validated) or Home | The email is confirmed **before** the redirect. If the exchange fails because the link was opened in another browser (or in Safari instead of the installed iOS PWA, which has separate storage), show "Your email is confirmed. Log in to continue" (EN/ES), not an error. Expired link: "This link has expired" + resend |
| **Log in** | `signInWithPassword({ email, password, options: { captchaToken } })` | `next` or the role's home | One generic message for wrong email or password. `email_not_confirmed` → the S6 screen with "Send the confirmation again" (`resend`). Map 429 / `over_*_rate_limit` to calm EN/ES text |
| **Google (PKCE)** | `signInWithOAuth({ provider: "google", options: { redirectTo: origin + "/auth/callback" } })`; no extra scopes | `/auth/callback` exchanges the code as above | Code is single-use, valid 5 minutes, same browser. `?error=access_denied` → "You cancelled…" (EN/ES). Linking to an existing email account is Supabase's automatic linking on verified emails only (06 §7) |
| **Where to go next** | Before sign-up, log-in or Google, the page stores `next` in `sessionStorage` (and app memory). Never in a URL | After the code exchange or log-in, the app reads `next`, then deletes it | **Same-origin guard:** accept `next` only if it is a path that starts with a single `/` (not `//`, not `/\`), and `new URL(next, location.origin).origin === location.origin`; otherwise go Home (or the booking draft). `/auth/callback` **ignores** any `next` query parameter. Redirect URLs never carry `next` or other data, because the production allow-list is exact (§2) and URLs leak into logs and history ([specs/auth-flow.md](specs/auth-flow.md)). `sessionStorage` does not survive a link opened in another browser; the confirm-email fallback then sends the user to log in, then Home or the draft |
| **Forgot** | `resetPasswordForEmail(email, { redirectTo: origin + "/auth/reset", captchaToken })` | Neutral "If that email has an account, we sent a link" | Same message for unknown and Google-only accounts. Email link lifetime 900 s (06 §6) |
| **Reset** | `/auth/reset?code=…` → `exchangeCodeForSession(code)` → `replaceState` → form → `updateUser({ password })` → `signOut({ scope: "others" })` | Signed in, success message | Same-browser rule as above; on failure offer "Send a new link". No third-party scripts on `/auth/*` except Turnstile; `Referrer-Policy: no-referrer` |
| **Refresh** | supabase-js refreshes the access token itself (`autoRefreshToken`) | — | Before each `/api` call take the token from `getSession()` (refreshes when expired). On a `401 invalid_token` from a function, call `refreshSession()` **once** and retry **once**; then send the user to log in. Functions never refresh tokens. Refresh-token rotation and reuse detection stay on |
| **Log out** | "Log out" button: `signOut({ scope: "local" })`. Account settings: "Log out of all devices": `signOut({ scope: "global" })`. After reset: `scope: "others"` | Public home; private caches and IndexedDB cleared on `SIGNED_OUT` | **Always pass the scope**: supabase-js defaults to `global`. A super_admin first calls `POST /api/console/logout` (needs the token), then `signOut`. Offline log-out behaviour must be verified by Vera (spec S3) |

`onAuthStateChange` drives the UI; compare the user id before reacting, because `SIGNED_IN` also fires on tab focus. The role shown in the UI (tab bar, Agents entry) is read from `profiles` and is **cosmetic**: every function and RPC checks again on the server.

### 5.2 The function auth guard: `requireUser` and `requireRole`

Owner of the code: `supabase-auth-engineer` (Vera) for `_lib/guard.ts`, `agent-console-engineer` (Linus) for the console additions. Shape (from 06 §11.2):

**Source of truth: the code and its tests, not a sketch here.** The guard is `netlify/functions/_lib/guard.ts`. Its tests are `tests/unit/guard.test.ts`, plus `tests/unit/guard-real-lib.test.ts`, which runs against the real supabase-js. The earlier reference is `knowledge/supabase-auth-engineer/examples/02-function-guard.mjs`. If this section and `guard.ts` disagree, `guard.ts` and its tests win, and this section gets corrected.

What the code does, in short:

- **`requireUser(req, { mode })`** is async; `mode` is `"claims"` or `"user"`. It returns a typed result `{ ok, status, code }` and never throws a `Response`; `_lib/http.ts` wraps the result. In order:
  1. `readConfig()` refuses to run if a secret or service-role key is present, by name or by value (D6): `500 internal`.
  2. The token is read only from `Authorization: Bearer` and is size- and shape-checked: `401 no_token` or `invalid_token`.
  3. The token's own header must be `ES256` with a plausible `kid` before supabase-js sees it, so a forged token never causes an Auth call.
  4. A **new client is built per request**, and `getClaims()` checks the signature and expiry against the JWKS.
  5. Identity checks: `aud`, `iss` (this project), `role` `authenticated`, a UUID `sub`, `is_anonymous !== true`, and `exp`.
  6. Mode `"user"` also calls `getUser()` and requires the same id.

  An Auth or JWKS error that is not a clear refusal (network, 5xx, 408, 429) is `503 auth_unavailable`. `requireUser` does **not** read the role.
- **`requireRole(ctx, role | roles)`** is async. It reads the role **fresh from `public.profiles` under RLS** as the caller. Any query error is `503 auth_unavailable`. No row, or a role that is not allowed, is `403 forbidden`. **For a `super_admin` there is no MFA step (D14, which supersedes the TOTP parts of D10.3, D8 and D13.4):** a Supabase sign-in at `aal1` is enough; `aal`, `amr` and the user's factors are not checked, so an `aal2` token passes too. If the context came from `"claims"` mode, `requireRole` makes **its own `getUser()` call** for the super_admin, so a deleted or revoked session is refused. A super_admin token with no `session_id` is `401 invalid_token`, because the console cookie is bound to the session.
- **`guard(req, { role, mode? })`** runs both functions. A route whose roles include `super_admin` is always forced to mode `"user"`.

Status mapping, as a checklist for the tests:
- Missing token: `401 no_token`.
- Bad signature, expired, wrong `aud`, `iss`, `role`, a `sub` that is not a UUID, `is_anonymous: true`, revoked session (on `getUser` routes): `401 invalid_token`.
- Auth or JWKS unreachable, Auth 5xx, or **any error from the profile query**: `503 auth_unavailable`.
- No profile row, or the wrong role: `403 forbidden`.
- A forbidden key in the environment, or missing config: `500 internal`. Only the variable name is logged, never a value.
- A `super_admin` at `aal1` or `aal2`: passes the guard (D14); no route returns `mfa_required`. `getUser()`, called by `requireUser` in mode `"user"` or else by `requireRole` itself, confirms the session still exists.

**Order in every handler** (the same order everywhere, so reviews are mechanical):

1. **Kill switch** (console routes only): Blobs `console-flags.enabled` and `CONSOLE_ENABLED`; off → `503 disabled`. No other work is done.
2. **Auth:** `requireUser(req, { mode: "claims" })` for ordinary routes; `requireUser(req, { mode: "user" })` for every super_admin route (Agents data, chat, jobs, proposals, Approve, console login). Both modes check the claims above. `"user"` also calls `getUser()`, which asks Supabase Auth, so it catches signed-out, deleted and banned users that a still-valid JWT would hide for up to an hour. Treat `GET /auth/v1/user` as **rate limited until verified** (06 §9.1): call it only on super_admin routes, once per request, never in a loop.
3. **Role:** `await requireRole(ctx, "super_admin")`, or the `guard()` wrapper, where needed. The role comes from `public.profiles`, read **on this request** with the caller's own client. Never from `user_metadata`, a JWT claim, the request body or a cache.
   - **No MFA step (D14, superseding D10.3 and D13.4):** for `super_admin`, `requireRole` does not check `aal`, `amr` or factors. A Supabase sign-in (`aal1`) plus the role, read fresh, reaches console `login`, which mints the console cookie **with no password (D15, superseding the D8 console password)**. This covers every super_admin route. **Risk accepted by the lead:** whoever holds her sign-in (email password or Google account) can use the console with nothing else; once `GITHUB_TOKEN` is set that includes Approve. A compromised admin account is contained by the lead in SQL: **demote first** (role back to `user`: `403 forbidden` on the next request), then delete the user's sessions (`getUser()` then refuses the token, and the console cookie is bound to that `session_id`), then rotate `CONSOLE_COOKIE_SECRET` and secure the sign-in (release-and-incident skill). Before `GITHUB_TOKEN` is set or payments go live, restore the console password (D15) and TOTP (D14) per [decisions.md](decisions.md).
   - Console routes then verify the `__Host-cc_console` cookie: signature, `exp`, idle time (no `aal2` check, D14), **`cookie.sub === caller.userId`** and `cookie.session_id` equal to the token's (a mismatch also revokes the `sid`), and `sid` not revoked; then CSRF: **`X-Console-CSRF` on every console request after `login`, GET included** (CL-5, W2-2c), plus `Origin` on POST (§4, console actions). Missing or expired cookie → `401 console_session_required`; CSRF failure → `403 csrf_failed`.
4. **Rate limit:** Blobs counters keyed by the **verified** user id (the Netlify rules already limit by IP before the function runs).
5. **Validation:** schema-check the body. Unauthenticated callers never see validation errors.
6. Do the work as the user: RLS-protected queries, or the narrow RPC.

**401 vs 403:** 401 means "we don't know who you are" (no token, bad or revoked token, missing or mismatched console cookie); the client may refresh and retry once. 403 means "we know who you are and the answer is no"; the client never retries.

**Warm instances are shared between users:** no module-level Supabase client, no module-level role or user cache, no memoised guard. Caching the JWKS public keys is fine. A unit test calls the guard twice in one process with two different users (06 F4).

### 5.3 Booking flow (no secret key)

A browser that holds the user's token can call PostgREST directly with the same key the Functions use. So **the function is not the wall; Postgres is.** The design:

- `authenticated` has **no insert, update or delete grant on `public.bookings`**, only `select` (with the "parties read bookings" policy). There is no insert policy. A direct `POST /rest/v1/bookings` fails with `42501`, whatever `price_cents` it carries.
- Bookings are created only by **`public.create_booking(...)`**, a `security definer` RPC, which computes the price itself from a price table in integer cents.
- Prices live in **`public.service_prices`** (reference data, public: anon and authenticated may `select` active rows; nobody may write through the API; the lead changes them by migration). **`public.quote_price(...)`** is a `security invoker`, `stable` SQL function with **`set search_path = ''`** and schema-qualified names, which both the quote and `create_booking` use, so the quoted price and the charged price cannot drift. It refuses more than **10** add-on codes, duplicates and unknown or inactive codes (`invalid_input`), so one call cannot do unbounded work.
- **Abuse limits live in SQL, not only in Blobs** (finding M4), because a user's token can call `create_booking` straight through PostgREST and skip the function's Blobs counter:
  - At most **3 open unpaid bookings** per user. An open unpaid booking has `status = 'requested'` and `payment_secured_at is null`. A fourth gets `open_booking_limit` (409).
  - An unpaid booking **releases its slot after 30 minutes**. `create_booking` first marks the caller's own unpaid `requested` bookings older than 30 minutes as `expired`, which frees both the cap and the slot (the partial unique index in §2 ignores `expired` rows). This check runs inside the RPC, so it needs no scheduled data job (O7). A scheduled sweep can be added later for tidiness, but nothing depends on it.
  - Both numbers (3 and 30 minutes) are suggestions. **Penny** confirms them with Marco, and makes `payment_secured_at` the column that the signed Stripe event (§5.5) sets when the hold or saved card is confirmed.

```mermaid
sequenceDiagram
  participant B as Browser
  participant Q as /api/quote
  participant C as /api/bookings-create
  participant P as Postgres (RLS + RPC)
  participant S as Stripe
  B->>Q: POST {service, zip, beds, baths, addons} (no sign-in)
  Q->>Q: Blobs throttle per hashed IP
  Q->>P: rpc quote_price(...) as anon
  P-->>Q: {price_cents, booking_fee_cents, total_cents}
  Q-->>B: 200 quote
  Note over B: sign in at the pay step (spec §3.1); draft kept in the browser
  B->>C: POST {property_id, service, scheduled_at, addons, draft_id} + Bearer
  C->>C: guard: getClaims → role read → Blobs limit → validate
  C->>P: rpc create_booking(...) as the user
  P->>P: auth.uid() not null; lock caller; property owned by caller; expire own unpaid > 30 min; cap 3 open unpaid; read size from the property row; quote_price(); insert status 'requested'
  P-->>C: {booking_id, price_cents, booking_fee_cents, total_cents}
  C->>S: create the payment object with the amounts FROM THE RPC, metadata.booking_id, idempotency key = booking_id (Penny)
  S-->>C: PaymentIntent id (the browser never supplies one)
  C->>P: rpc attach_payment(booking_id, intent_id, ts, sig) as the user; sig = HMAC under STRIPE_DB_SECRET
  C-->>B: 201 {booking_id, amounts, Stripe client secret} (only after attach succeeds)
```

**`create_booking` contract** (Rowan writes the SQL, Argus reviews against the 06 §13 checklist):

```sql
public.create_booking(p_property_id uuid, p_service text, p_scheduled_at timestamptz, p_addons text[])
  returns table (booking_id uuid, price_cents int, booking_fee_cents int, total_cents int)
  language plpgsql security definer set search_path = ''
-- revoke all on function ... from public, anon, authenticated; grant execute ... to authenticated;
```
1. `auth.uid()` null → raise `not_authenticated` (`28000`).
2. `p_addons` is not null, has at most **10** entries and no duplicates; else `invalid_input`.
3. **Lock the caller:** `perform 1 from public.profiles where id = auth.uid() for update;`. This serialises one user's concurrent calls, so two parallel requests cannot both pass the cap in step 6.
4. The property must exist **and** `owner_id = auth.uid()`; else raise `not_found` (the same error for "not yours", so nothing leaks).
5. **Release stale holds:** `update public.bookings set status = 'expired' where customer_id = auth.uid() and status = 'requested' and payment_secured_at is null and created_at < now() - interval '30 minutes';`
6. **Cap:** if the caller still has 3 or more bookings with `status = 'requested'` and `payment_secured_at is null`, raise `open_booking_limit`.
7. `p_service` and every add-on must be active rows in `public.service_prices`; `p_scheduled_at` must be in the bookable window (rules from Marco/Penny); else `invalid_input`.
8. **Size comes from the property row** (`beds`, `baths`, `sq_ft`), never from the caller.
9. `price_cents := public.quote_price(...)`; `booking_fee_cents := greatest(round(price_cents * 0.07), 500)::int`; `commission_cents := round(price_cents * 0.13)`. All `int`; all `check (... >= 0)`. The exact rounding rule, the Plus 3% fee and the 10% top-rated commission (known only when a pro accepts) are **Penny's** to specify; `accept_job` may recompute the commission.
10. Insert with `status = 'requested'`, `customer_id = auth.uid()`, the add-ons; a `unique_violation` on the slot index becomes `slot_unavailable`. Return only the four values above.

Steps 2, 3, 5, 6 and 10 were checked as a plain-SQL sketch against Postgres 16 with the Supabase shim on 2026-12-08: same slot → `slot_unavailable`; fourth open unpaid booking → `open_booking_limit`; 11 add-ons → `invalid_input`; a 31-minute-old unpaid booking is expired, and its slot and cap place are free again; `anon` cannot execute.

**`attach_payment(p_booking_id, p_intent_id, p_ts, p_sig)`** (decided, ADR 0002 §8.7; S9): the **client never supplies a PaymentIntent id**. The function creates the PaymentIntent and passes the id it got from Stripe, with an HMAC proof under `STRIPE_DB_SECRET` over `cc-attach-v1|booking_id|intent_id|customer_id|ts` (same key encoding as the webhook: 64 hex characters, decoded to 32 bytes; 60 s window). Callable by `authenticated` only, because the function holds the user's token, but a browser that calls it directly through REST has no secret to sign with and gets `CS401`. Inside: `auth.uid()` is the booking's customer, `status = 'requested'`, the booking is under 30 minutes old, and the id is stored **once** (the same id again is a no-op; a different one is `payment_already_attached`). The Stripe client secret goes to the browser only after it succeeds; if it fails, the function cancels the intent it just created. A stored id is still never trusted alone, so **before every later Stripe write on it** (the stale-row cancels in `bookings-create`, the cancels in `bookings-cancel` and `release_hold`, the captures in `complete_job` and `cancel_booking`) one helper, `_lib/stripe-writes.ts`, retrieves the PaymentIntent with the read-only key and requires `metadata.booking_id` equal to the booking, `usd` and the amount the action expects; on a mismatch it makes **no** Stripe call, answers `409 payment_mismatch` and raises the alert `stripe_write_mismatch` (ADR 0002 §8.7, §8.8). A booking that has expired must not be revived by a late Stripe event; the webhook RPC (§5.5) only moves a booking forward when the PaymentIntent, verified by Stripe's signature and re-fetched from Stripe, carries that stored id, `metadata.booking_id` equal to the booking and an amount equal to `total_cents`, and a hold secured for an expired booking is released by the customer's own cancel path (ADR 0002 §8.4).

**pgTAP tests (Tessa):** direct insert into `bookings` → `42501`; direct `update bookings set price_cents` → `42501`; `create_booking` for someone else's property → `not_found`; `create_booking` ignores any price input (there is none) and matches `quote_price`; anon → `42501`; a fourth open unpaid booking → `open_booking_limit`; an unpaid booking aged past 30 minutes (fixture `created_at` moved back) no longer counts and its slot can be booked again; 11 add-ons → `invalid_input` (in both `create_booking` and `quote_price`).

**What the quote route protects, honestly:** `quote_price` is executable by `anon`, so anyone can also call it straight through Supabase REST with the public key. The Blobs throttle on `/api/quote` protects our **function invocations and credits**, not the database. That is acceptable: the data is public, the function is read-only and cheap, and Supabase applies its own limits. If abuse shows up, revoke `anon` execute and require sign-in for exact quotes (a product decision for Marco).

**Decided 2026-12-10 (D11, D12): how this section changes.** These rules refine the steps above; where they differ, these apply.
- **D11 (payments switch, [booking-expiry.md](specs/booking-expiry.md)):** while `payments_enabled` is off, step 5 releases only the caller's requests whose date has passed, and the cap in step 6 counts `requested` plus `accepted` with a future date, at **10**; `accept_job` needs no payment. While it is on, the rules above apply (30-minute release, cap of **3** unpaid `requested`, `accept_job` needs `payment_secured_at`), and `accept_job` also re-runs the pro trust rules, payout status included, raising `pro_unavailable` (ADR 0003 §5.2 step 6b, W4-2). The numbers live in `private.booking_rules()`.
  - **D11 cap rule (the lead approved the cap of 10):** while payments are off, a customer holds at most **10** open bookings, counting `requested` plus `accepted` with `scheduled_at` in the future; a started job and an `accepted` job whose date has passed do not count. The 11th `create_booking` raises `open_booking_limit`. While payments are on the cap is 3 unpaid `requested` holds (accepted and secured jobs do not count).
- **D12 (provider model, [ADR 0003](adr/0003-provider-model.md)):** after `create_booking`, the customer picks a pro from `list_available_pros` and calls `assign_pro`, or leaves the request for the lead; while the request is still `requested`, `unassign_pro(p_booking_id)` ("Any available pro" in the choose-a-pro sheet) sends it back to the lead's queue. The assigned pro calls `accept_job` or `release_job`, reads the address and, inside the window, the access notes only through `get_job_access`, then `start_job` (only from 2 hours before to 4 hours after the start) and `complete_job`. `list_available_pros`, `assign_pro` and `unassign_pro` share a per-user limit of 60 calls an hour and 300 a day, and a booking takes at most 5 customer assignments (`assign_pro` and `reassign_pro`; `unassign_pro` and the lead's assignments do not count). New error words (all `P0001`) `pro_unavailable`, `outside_job_window`, `reapply_too_soon`, `rate_limited` and `assignment_limit`; the client mapping is ADR 0003 §12.3. No Netlify Function is added: every call is a direct RPC with the user's token.
  - **`assign_pro` and `unassign_pro` return their refusals as data (W4-1).** Both return `text`: `'assigned'` / `'unassigned'` on success, otherwise the refusal word as the result with HTTP 200 (`assign_pro`: `invalid_input`, `not_found`, `invalid_transition`, `pro_unavailable`, `assignment_limit`; `unassign_pro`: `invalid_input`, `not_found`, `invalid_transition`). Only `not_authenticated` (`28000`), `rate_limited` (`P0001`) and a missing grant (`42501`) are raised. Reason: the rate counter is written before the checks, and a raised refusal would roll it back, so failed probes would be free. The client treats any result other than the success word as a refusal (`src/booking/market.ts`). `unassign_pro` is idempotent (an unassigned `requested` booking answers `'unassigned'` with no write), refuses anything but `requested` (a customer cannot take a job back from a pro who accepted), leaves `pro_declined_at` alone and writes one `unassign_pro` audit row. `security definer` functions after D11 and D12: **13** (06 catch-all).

Later steps (pro accepts, job starts, completion with photos, capture, payouts, cancellation fees) are Penny's design. Each follows the same rule: status changes through one narrow RPC per business action (`accept_job`, `start_job`, `complete_job`, `cancel_booking`), and Stripe calls only from a function that holds the user's token.

### 5.4 Realtime
Clients subscribe to `bookings` changes. RLS applies to Realtime as well, so a user only receives rows they can select.

### 5.5 Exceptions: functions without a user token

| Function | How it is trusted instead | Database access | Status |
|---|---|---|---|
| **Stripe webhook** (D9, [ADR 0002](adr/0002-stripe-webhook-verification.md)) | **In the function, before any parsing or database work:** refuse a raw body over **64 KB** (`413`, with an alert, so a real oversize event is noticed), then `stripe.webhooks.constructEvent(raw, sig, STRIPE_WEBHOOK_SECRET, 300)`; any failure → `400 invalid_signature`. `event.livemode` must match the deploy context, and the mode comes from the prefix of `STRIPE_RESTRICTED_KEY` (`rk_live_` or `rk_test_` only; any other prefix, or a live key outside the Production context, is `500 misconfigured` and an alert: fail closed; live Stripe values exist in the Production context only). A type not on the allow-list → `200`, no database call; so is a PaymentIntent with no `metadata.booking_id` (a Billing invoice intent; logged, no RPC; a dispute in that case also raises an alert) and an `event.account` that differs from the retrieved account (alert). Then re-fetch the object from Stripe with the read-only `STRIPE_RESTRICTED_KEY` and send the **retrieved** values. **In Postgres:** `public.apply_stripe_event(event_id, type, object_id, intent_id, booking_id, amount_cents, currency, status, ts, sig)`, `security definer`, `set search_path = ''`. It checks formats, then \|now − ts\| ≤ **60 s**, then `sig` = HMAC-SHA256 under `STRIPE_DB_SECRET` from Vault over the canonical string (the key is the **32 bytes decoded from 64 hex characters**, the same text in Netlify and Vault, pinned by one shared test vector; compared as HMACs under a random per-call key), then the allow-list; inserts the event id into `public.stripe_events` (each event **once**); locks the booking; checks the stored PaymentIntent id, `usd` (a well-formed other currency is recorded as `rejected_mismatch`) and the amount; applies only a forward transition. Named SQLSTATEs: `CS401` bad signature, `CS408` stale call, `CS422` malformed input (function → `500`, Stripe retries), `CS409` not ready yet (function → `503`, Stripe retries; ADR 0002 §8); transient Postgres or Stripe errors → `503 retry_later`. Mismatches are recorded (`rejected_*`, `needs_cancel`) and answered `200` with an alert. 2xx only after commit. **Alerts (ADR 0002 §8.8):** one entry per alert in the `audit` Blobs store, shown in the console; Stripe's failure emails to the lead and a weekly SQL check of `public.stripe_events` back it up. **Stripe writes** (cancel, capture, refund) never happen in the webhook; every one elsewhere on a stored PaymentIntent id goes through the `_lib/stripe-writes.ts` check (§5.3) | `anon` executes that one RPC (on the named exception list of the 06 §13 catch-all test; `public.max_payment_cents()` is **not** on it: execute is revoked from `public`, `anon` and `authenticated`); the `stripe_events` ledger has RLS on and no grants | **Decided (D9).** Design reviewed by Argus, Penny, Rowan before phase 5. A secret key and an Edge Function are rejected (ADR 0002) |
| **Scheduled keep-alive** | Nothing to trust: it calls `public.keepalive()`, a `security invoker` SQL function with `set search_path = ''` that returns `1` and reads no table; `execute` revoked from `public` and `authenticated`, granted to `anon` only | None beyond a trivial query, enough to keep the Free project from pausing | Decided |
| Scheduled data jobs (reminders, nightly sync, the pre-visit Stripe hold) | One narrow `security definer` RPC per job that checks HMAC(`JOB_DB_SECRET`, timestamp) from Vault and rejects timestamps older than 300 s (06 §11.3). Proposed: align with D9 (60 s window, HMAC over the job's typed fields) | Only that job's action | **OPEN, per job:** the lead approves each one. Not built yet |
| Background agent job | Signed trigger from `console.ts`, which ran the full super_admin guard: HMAC over `` `${jobId}.${ts}` ``, `ts` at most 60 s old, and the job runs only from status `queued`, flipped once with a strongly consistent conditional write (§4, function inventory) | No Supabase access needed | Decided |

Nell must confirm whether a deployed scheduled function can also be called by URL; until confirmed, assume yes, which is why every data-job RPC checks its own secret and the keep-alive touches no data.

## Sources

- [P1] Supabase — API keys: https://supabase.com/docs/guides/getting-started/api-keys
- [P2] Supabase — Pricing: https://supabase.com/pricing
- [P3] Supabase free-tier summary (pausing behavior): https://aiagencyplus.com/supabase-free-tier-limits/
- Supabase — Row Level Security: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase — Securing your API (grants and RLS): https://supabase.com/docs/guides/api/securing-your-api
- Supabase — PKCE flow, sign out scopes, sessions, JWTs (getClaims): see the source list in [06-security.md](06-security.md); the raw `.mdx` files were fetched there on 2026-12-08
- [N1] Netlify — Functions configuration (60 s sync, 15 min background): https://docs.netlify.com/build/functions/configuration/
- [N2] Netlify — Background functions: https://docs.netlify.com/build/functions/background-functions/
- [N3] Netlify — Functions API (streaming limits): https://docs.netlify.com/build/functions/api/
- [N4] Netlify — Functions overview: https://docs.netlify.com/build/functions/overview/
- [N5] Netlify — Environment variables overview: https://docs.netlify.com/build/environment-variables/overview/
- [N6] Netlify — Get started with environment variables: https://docs.netlify.com/build/environment-variables/get-started/
- [N7] Netlify — Blobs: https://docs.netlify.com/build/data-and-storage/netlify-blobs/
- [N8] Netlify — Build hooks: https://docs.netlify.com/build/configure-builds/build-hooks/
- Netlify — Ignore builds: https://docs.netlify.com/build/configure-builds/ignore-builds/
- Netlify — Rate limiting (2 code-based rules on Free; `config.rateLimit`): https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/
- Netlify — Scheduled functions: https://docs.netlify.com/build/functions/scheduled-functions/
- Supabase — Edge Functions default secrets (why an Edge Function is rejected, ADR 0002): https://supabase.com/docs/guides/functions/secrets
- Supabase — MFA (`aal2`; not required since D14, kept for turning TOTP back on): https://supabase.com/docs/guides/auth/auth-mfa
- Stripe — Webhooks: https://docs.stripe.com/webhooks
