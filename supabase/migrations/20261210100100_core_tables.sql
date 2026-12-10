-- Phase 1, migration 2: service_prices, pros, properties, bookings, reviews, with grants and RLS.
-- Source of truth: docs/03-architecture.md section 2 (grants, policies) and section 5.3, and
-- docs/adr/0002-stripe-webhook-verification.md section 8.1 (additive payment columns).
-- Every table: RLS on, `revoke all` from the client roles, then only the grants listed here.

-- ---------------------------------------------------------------- service_prices (reference data)
-- Written only by migrations. price_cents is the base price; per_bed_cents and per_bath_cents scale it by the
-- size read from the property row. Marco and Penny own the real values and the pricing model.
create table public.service_prices (
  code           text primary key check (code ~ '^[a-z0-9_]{1,40}$'),
  kind           text not null check (kind in ('service', 'addon')),
  price_cents    int  not null check (price_cents >= 0),
  per_bed_cents  int  not null default 0 check (per_bed_cents >= 0),
  per_bath_cents int  not null default 0 check (per_bath_cents >= 0),
  active         boolean not null default true,
  is_test_value  boolean not null default false,   -- true = placeholder, NOT a real price
  created_at     timestamptz not null default now()
);
comment on table public.service_prices is
  'Reference prices in integer cents. Rows with is_test_value = true are PLACEHOLDERS for development, not real prices.';
alter table public.service_prices enable row level security;
revoke all on public.service_prices from anon, authenticated;
grant select on public.service_prices to anon, authenticated;
create policy "service_prices: read active rows" on public.service_prices
  for select to anon, authenticated using (active);

-- TEST VALUES ONLY. Not Marco's or Penny's numbers. Replace them in a later migration before launch
-- (update the rows and set is_test_value = false), never by hand.
insert into public.service_prices (code, kind, price_cents, per_bed_cents, per_bath_cents, active, is_test_value) values
  ('standard',         'service',  9000, 1500, 1000, true,  true),
  ('deep',             'service', 14000, 2500, 1500, true,  true),
  ('move_out',         'service', 16000, 2500, 2000, true,  true),
  ('inside_fridge',    'addon',    2500,    0,    0, true,  true),
  ('inside_oven',      'addon',    3000,    0,    0, true,  true),
  ('interior_windows', 'addon',    4000,    0,    0, true,  true),
  ('laundry',          'addon',    2000,    0,    0, false, true);   -- inactive on purpose: tests refuse it

-- ---------------------------------------------------------------- pros
create table public.pros (
  id                      uuid primary key references public.profiles (id) on delete cascade,
  bio                     text check (char_length(bio) <= 2000),
  service_zips            text[] not null default '{}' check (cardinality(service_zips) <= 50),
  hourly_floor_cents      int check (hourly_floor_cents >= 0),
  rating                  numeric(3,2) not null default 0,              -- trust: no client write grant
  background_check_status text not null default 'pending'
    check (background_check_status in ('pending', 'passed', 'failed')), -- trust: no client grant at all
  stripe_account_id       text,                                         -- trust: no client grant at all
  active                  boolean not null default false,               -- trust: set by the lead or a super_admin RPC
  payout_status           text not null default 'pending'
    check (payout_status in ('pending', 'restricted', 'enabled')),      -- ADR 0002 8.1: written by the webhook RPC only
  stripe_synced_at        timestamptz,                                  -- ADR 0002 8.1
  created_at              timestamptz not null default now()
);
alter table public.pros enable row level security;
revoke all on public.pros from anon, authenticated;
-- The public sees the public columns only, so `select *` fails with 42501: clients name the columns.
grant select (id, bio, service_zips, hourly_floor_cents, rating, active) on public.pros to anon, authenticated;
grant update (bio, service_zips) on public.pros to authenticated;
create policy "pros: public reads active pros" on public.pros
  for select to anon, authenticated using (active);
create policy "pros: a pro reads own row" on public.pros
  for select to authenticated using (id = (select auth.uid()));
create policy "pros: a pro updates own row" on public.pros
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- ---------------------------------------------------------------- properties
create table public.properties (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  kind         text check (kind in ('home', 'str', 'rental', 'investment')),
  address_line text check (char_length(address_line) <= 200),
  zip          text check (zip ~ '^[0-9]{5}$'),
  beds         int check (beds between 0 and 20),
  baths        numeric check (baths between 0 and 20),
  sq_ft        int check (sq_ft > 0),
  ical_url     text check (char_length(ical_url) <= 500),
  access_notes text check (char_length(access_notes) <= 1000),
  created_at   timestamptz not null default now()
);
create index properties_owner_id_idx on public.properties (owner_id);
alter table public.properties enable row level security;
revoke all on public.properties from anon, authenticated;
-- The owner manages their own rows. owner_id is set by default and never updated. Nobody else has any grant path:
-- an assigned pro reads access_notes only through a future narrow RPC in the job window (deferred).
grant select, insert, delete on public.properties to authenticated;
grant update (kind, address_line, zip, beds, baths, sq_ft, ical_url, access_notes) on public.properties to authenticated;
create policy "properties: owner reads" on public.properties
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "properties: owner inserts" on public.properties
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "properties: owner updates" on public.properties
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "properties: owner deletes" on public.properties
  for delete to authenticated using (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------- bookings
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
  price_cents           int not null check (price_cents >= 0),         -- money: set only by create_booking
  booking_fee_cents     int not null check (booking_fee_cents >= 0),
  commission_cents      int not null check (commission_cents >= 0),
  total_cents           int generated always as (price_cents + booking_fee_cents) stored,   -- ADR 0002 8.1
  stripe_payment_intent text check (char_length(stripe_payment_intent) <= 255),
  payment_secured_at    timestamptz,   -- set only by the Stripe webhook RPC (phase 5); null = unpaid (03 5.3 limits)
  -- ADR 0002 8.1, additive payment columns. No client grant; written only by phase 5 RPCs.
  payment_status        text not null default 'unpaid'
    check (payment_status in ('unpaid', 'failed', 'secured', 'captured', 'cancelled')),
  capture_cents         int check (capture_cents >= 0),
  captured_cents        int check (captured_cents >= 0),
  captured_at           timestamptz,
  disputed_at           timestamptz,
  created_at            timestamptz not null default now()
);
create index bookings_customer_id_idx on public.bookings (customer_id);
create index bookings_pro_id_idx      on public.bookings (pro_id);
create index bookings_property_id_idx on public.bookings (property_id);
-- One live booking per property and time. Cancelled and expired rows release the slot (03 5.3).
create unique index bookings_one_live_booking_per_slot on public.bookings (property_id, scheduled_at)
  where status not in ('cancelled', 'expired');
-- A PaymentIntent belongs to at most one booking.
create unique index bookings_stripe_payment_intent_key on public.bookings (stripe_payment_intent)
  where stripe_payment_intent is not null;
alter table public.bookings enable row level security;
revoke all on public.bookings from anon, authenticated;
-- Read only. Created and moved between statuses only by security definer RPCs (03 5.3).
grant select on public.bookings to authenticated;
create policy "bookings: parties read" on public.bookings
  for select to authenticated using ((select auth.uid()) in (customer_id, pro_id));
-- Deliberately NO insert, update or delete policy.

-- ---------------------------------------------------------------- reviews
create table public.reviews (
  booking_id uuid primary key references public.bookings (id),
  rating     int not null check (rating between 1 and 5),
  body       text check (char_length(body) <= 2000),
  created_at timestamptz not null default now()
);
alter table public.reviews enable row level security;
revoke all on public.reviews from anon, authenticated;
-- Read only. Written by a future submit_review RPC that also updates pros.rating (deferred).
grant select on public.reviews to authenticated;
create policy "reviews: booking parties read" on public.reviews
  for select to authenticated using (exists (
    select 1 from public.bookings b
    where b.id = booking_id and (select auth.uid()) in (b.customer_id, b.pro_id)));

-- ---------------------------------------------------------------- audit trail for booking status changes
-- 06 section 13 item 8: money, status and trust changes write an audit row. Not exposed to the API.
create table private.booking_events (
  id          bigint generated always as identity primary key,
  booking_id  uuid not null,            -- no foreign key: the history outlives the booking
  actor       uuid,                     -- auth.uid() of the caller
  action      text not null,
  from_status text,
  to_status   text,
  created_at  timestamptz not null default now()
);
alter table private.booking_events enable row level security;   -- no policies: only the owner reads it
revoke all on private.booking_events from public, anon, authenticated;
