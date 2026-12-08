# 03 — Architecture: Static Netlify Site + Netlify Functions + Supabase

> Research date: 2026-12-08. Sources are at the bottom.

## 1. Overview

```
 Phone / desktop browser (installed PWA)
 ├── Static app (HTML/CSS/JS, service worker, manifest)   ← Netlify CDN
 │     └── supabase-js with PROJECT URL + PUBLISHABLE KEY   → Supabase (Auth, Postgres+RLS, Storage, Realtime)
 └── fetch('/api/...')                                      → Netlify Functions (Node/TypeScript)
                                                                 ├── Supabase SECRET key   (server only)
                                                                 ├── Stripe secret key      (server only)
                                                                 ├── ANTHROPIC_API_KEY      (Agent Console)
                                                                 ├── GITHUB_TOKEN           (Agent Console)
                                                                 └── Netlify Blobs          (jobs, rate limits, audit log)
 GitHub repo (main) ── push ──> Netlify build & deploy (continuous deployment)
```

**Rule of thumb:**
- The browser talks to Supabase **directly** for anything RLS can protect: profiles, a user's own bookings, reviews, messages.
- It talks to **Netlify Functions** for anything that needs a secret or a trusted calculation: prices, payments, payouts, admin actions, the Agent Console.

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
- **Redirect URL allow-list** (Auth, URL configuration): the production URL and the deploy-preview pattern `https://deploy-preview-*--<site>.netlify.app`. Set the Site URL to production. Keep the list exact; no bare wildcards.
- **Roles** live in `public.profiles.role` and are never read from `user_metadata` (users can edit it). Only the project lead sets a role, in the Supabase dashboard SQL editor, never through the API.

### Core schema (first draft)

```sql
-- role: user | pro | host | super_admin. Granted only by the lead (dashboard SQL editor).
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  role text not null default 'user' check (role in ('user','pro','host','super_admin')),
  full_name text,
  phone text,
  preferred_lang text default 'en' check (preferred_lang in ('en','es')),
  created_at timestamptz not null default now()
);
create table public.pros (
  id uuid primary key references public.profiles on delete cascade,
  bio text, service_zips text[], hourly_floor_cents int, rating numeric default 0,
  background_check_status text default 'pending', stripe_account_id text,  -- protected: written only by security definer RPCs
  active boolean default false
);
create table public.properties (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles on delete cascade,
  kind text check (kind in ('home','str','rental','investment')),
  address_line text, zip text, beds int, baths numeric, sq_ft int,
  ical_url text, access_notes text  -- access_notes visible to the assigned pro only (via a view or function)
);
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.profiles,
  pro_id uuid references public.pros,
  property_id uuid not null references public.properties,
  service text not null, scheduled_at timestamptz not null,
  status text not null default 'requested'
    check (status in ('requested','accepted','in_progress','completed','cancelled','disputed')),
  price_cents int not null, booking_fee_cents int not null, commission_cents int not null,  -- protected: set by a security definer RPC
  stripe_payment_intent text, created_at timestamptz default now()
);
create table public.reviews (
  booking_id uuid primary key references public.bookings,
  rating int check (rating between 1 and 5), body text, created_at timestamptz default now()
);

alter table public.profiles   enable row level security;
alter table public.pros       enable row level security;
alter table public.properties enable row level security;
alter table public.bookings   enable row level security;
alter table public.reviews    enable row level security;
```

#### Signup trigger (creates the profile)
The only function in a non-exposed schema. It inserts the `id` and nothing else, so `role` always comes from the column default (`'user'`). It never reads `raw_user_meta_data`, which the user controls.

```sql
create schema private;
revoke all on schema private from public, anon, authenticated;

create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end $$;
revoke all on function private.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();
```

#### `profiles`: grants and RLS
Supabase grants new `public` tables to `anon` and `authenticated` by default, so strip that first and add back only what is needed.

```sql
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name, phone, preferred_lang) on public.profiles to authenticated;  -- never role
revoke insert, delete on public.profiles from anon, authenticated;  -- rows come from the trigger and cascade from auth.users

create policy "profiles_select_own" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);
create policy "profiles_update_own" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);
```

**Removed:** the earlier "update own profile" policy with a table-wide update grant. It let any user set their own `role` (rated Critical by Argus). The column-level grant above is what protects `role`; the policy only limits which row can be edited.

#### Other tables (examples)
```sql
create policy "public active pros" on public.pros
  for select to anon, authenticated using (active);

create policy "owner manages properties" on public.properties
  for all to authenticated using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);

create policy "parties read bookings" on public.bookings
  for select to authenticated using ((select auth.uid()) in (customer_id, pro_id));
-- No insert/update policy for bookings: they are created and moved between statuses
-- only through security definer RPCs, so prices and statuses cannot be forged.
```

**Guidelines:**
- Columns with money or trust signals (`price_cents`, `status`, `rating`, `background_check_status`, `stripe_account_id`, `role`) are written **only** by `security definer` RPCs (or, for `role`, by the lead in the dashboard). No client policy or column grant covers them (D6).
- Every such RPC: `revoke execute ... from public, anon`; check `auth.uid()` and the caller's role inside; `set search_path = ''`; schema-qualify every name. Functions call it with the caller's own token.
- Wrap `auth.uid()` in `select` inside policies (better performance), and index columns used in policies.
- Write RLS tests (see [05-testing-accessibility.md](05-testing-accessibility.md)).
- **Storage:** a private bucket `job-photos/{booking_id}/...`. A policy lets the assigned pro upload and both parties read.

#### `profiles` tests (pgTAP-style)
Run as each role with `set local role` plus `set local request.jwt.claims`. The plain-SQL form of each case was run against Postgres 16 with the Supabase shim; the pgTAP wrapper itself was not run (pgTAP is not installed here).

```sql
begin;
select plan(8);
-- fixtures: two users; the trigger creates their profiles
insert into auth.users (id, raw_user_meta_data) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '{"role":"super_admin"}'),  -- hostile metadata
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '{}');

select is((select role from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  'user', 'trigger creates the row with role user and ignores metadata role');

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"}';
select is((select count(*) from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 1::bigint,
  'a user reads their own row');
select is((select count(*) from public.profiles where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'), 0::bigint,
  'a user cannot read another user''s row');
select lives_ok($$update public.profiles set full_name = 'Ana' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$,
  'a user can edit their own name');
select throws_ok($$update public.profiles set role = 'super_admin' where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$,
  '42501', null, 'a user cannot change their role (permission denied)');
select throws_ok($$delete from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$,
  '42501', null, 'a user cannot delete their profile');
reset role;
set local role anon;
select throws_ok($$select * from public.profiles$$, '42501', null, 'anon has no access');
reset role;
select is((select role from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  'user', 'role is still user after the attempts');
select * from finish();
rollback;
```

Notes for the tests:
- Updating another user's row is not an error: RLS hides it, so it touches 0 rows. Over REST that is `200` with `[]`. Assert on the row count, not on an error.
- Changing `role` is an error (`42501`) because the column has no update grant. Over REST it surfaces as a PostgREST error carrying `42501` (not verified here), not an empty `200`.

## 3. Netlify

**Plan: Free** (decision D3 in [decisions.md](decisions.md)). Background functions are included. There are 2 code-based rate-limit rules per project, and 300 credits a month with a hard limit: when they run out, the site pauses. Keep production deploys few and batched, and skip builds for docs-only changes with the `ignore` command.

### Functions and their limits [N1][N2][N3]

| Type | Limit | Use in CleanConnect |
|---|---|---|
| Synchronous function | **60 s** execution limit (not configurable) | Price quotes, creating a booking, Stripe PaymentIntent, admin endpoints, console login |
| Streaming response | **60 s** execution limit, **20 MB** response | Agent chat (token streaming) |
| **Background function** (`config.background = true`) | **15 min**; the client gets an immediate `202` | Long agent jobs, payout reports, iCal sync for many properties |
| Scheduled function (cron) | Runs on a schedule | Supabase keep-alive, nightly iCal sync, reminder notifications |

Use the modern function signature: `export default async (req: Request, context: Context) => Response`, with `export const config = { path: "/api/..." }` [N4].

### Environment variables [N5][N6]
- Set secrets in the **Netlify UI/CLI**, never in `netlify.toml` or the repo. Give secrets the **Functions** scope only, so they are not exposed to the build or injected into the client bundle.
- **Client-side values** are only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, which the build injects into the static bundle.
- **Server-only values:** `SUPABASE_SECRET_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, `CONSOLE_PASSWORD_HASH`, `CONSOLE_SESSION_SECRET`.

### Netlify Blobs [N7]
- A key-value store you can use from functions with no setup: `getStore(name)`. Objects can be up to 5 GB and keys up to 600 bytes.
- The default is **eventual consistency**: updates reach every edge within 60 s. Use **`consistency: "strong"`** for job status, rate-limit counters and approvals, where a stale read is a bug.
- Use it for small server-side state that does not belong in Postgres: agent job state, proposals, rate-limit buckets, audit logs.

### Deploys
- **Continuous deployment:** every push to `main` builds and deploys production. Pull requests get **deploy previews**.
- **Build hooks:** a secret URL; `POST` to it triggers a build [N8]. Keep one as a fallback for the Agent Console (see [04](04-agent-console.md)).

### `netlify.toml` (sketch)

```toml
[build]
  command = "npm run build"        # builds the static site and agents.json
  publish = "dist"
  # Free plan: skip builds when only docs or agent definitions changed (saves deploy credits)
  ignore = "git diff --quiet $CACHED_COMMIT_REF $COMMIT_REF -- . ':(exclude)docs' ':(exclude).claude' ':(exclude)CLAUDE.md'"

[functions]
  directory = "netlify/functions"
  node_bundler = "esbuild"

[[headers]]
  for = "/*"
  [headers.values]
    Content-Security-Policy = "default-src 'self'; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.stripe.com; img-src 'self' data: blob: https://*.supabase.co; script-src 'self' https://js.stripe.com; frame-src https://js.stripe.com; style-src 'self' 'unsafe-inline'; base-uri 'self'; frame-ancestors 'none'"
    Referrer-Policy = "strict-origin-when-cross-origin"
    X-Content-Type-Options = "nosniff"
    Permissions-Policy = "geolocation=(self), camera=(self)"

[[headers]]
  for = "/manifest.webmanifest"
  [headers.values]
    Content-Type = "application/manifest+json"

[[headers]]
  for = "/console/*"
  [headers.values]
    X-Robots-Tag = "noindex, nofollow"
    Cache-Control = "no-store"
```

## 4. Repository layout (proposed)

```
/
├── index.html, book.html, pro/, host/, console/     # static pages (or a Vite build into dist/)
├── src/                                              # client JS/TS modules, i18n (en/es)
├── public/manifest.webmanifest, sw.js, icons/, offline.html
├── netlify/functions/
│   ├── quote.ts                # server-authoritative pricing
│   ├── bookings-create.ts      # inserts a booking with the secret key after validating it
│   ├── stripe-webhook.ts
│   ├── keepalive.ts            # scheduled
│   ├── console-login.ts        # Agent Console (see doc 04)
│   ├── agents-list.ts
│   ├── agent-chat.ts           # streaming
│   ├── agent-job-background.ts # background, 15 min
│   ├── job-status.ts
│   └── proposal-approve.ts
├── supabase/migrations/*.sql, supabase/tests/*.sql
├── .claude/agents/*.md         # the expert agent team (listed by the console)
├── scripts/build-agents-json.mjs
├── tests/ (unit, e2e)
└── docs/
```

## 5. Data flows

**Booking:**
1. The client calls `/api/quote`, which computes the price from `properties` and the `services` price table.
2. The client calls `/api/bookings-create`. The function checks the user's JWT (from `Authorization: Bearer <access_token>`), recomputes the price, creates a Stripe PaymentIntent (manual capture or a card hold), and inserts the booking with the secret key.
3. The pro accepts the job; a function updates the status.
4. After the job is marked complete with photos, the function captures the payment and pays out through Stripe Connect.

**Auth in functions:** verify the user by calling `supabase.auth.getUser(token)`, or verify the JWT against the project's JWKS. Never trust a `user_id` sent in the request body.

**Realtime:** clients subscribe to `bookings` changes. RLS applies to Realtime as well.

## Sources

- [P1] Supabase — API keys: https://supabase.com/docs/guides/getting-started/api-keys
- [P2] Supabase — Pricing: https://supabase.com/pricing
- [P3] Supabase free-tier summary (pausing behavior): https://aiagencyplus.com/supabase-free-tier-limits/
- Supabase — Row Level Security: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase — Securing your API (grants and RLS): https://supabase.com/docs/guides/api/securing-your-api
- [N1] Netlify — Functions configuration (60 s sync, 15 min background): https://docs.netlify.com/build/functions/configuration/
- [N2] Netlify — Background functions: https://docs.netlify.com/build/functions/background-functions/
- [N3] Netlify — Functions API (streaming limits): https://docs.netlify.com/build/functions/api/
- [N4] Netlify — Functions overview: https://docs.netlify.com/build/functions/overview/
- [N5] Netlify — Environment variables overview: https://docs.netlify.com/build/environment-variables/overview/
- [N6] Netlify — Get started with environment variables: https://docs.netlify.com/build/environment-variables/get-started/
- [N7] Netlify — Blobs: https://docs.netlify.com/build/data-and-storage/netlify-blobs/
- [N8] Netlify — Build hooks: https://docs.netlify.com/build/configure-builds/build-hooks/
- Netlify — Scheduled functions: https://docs.netlify.com/build/functions/scheduled-functions/
