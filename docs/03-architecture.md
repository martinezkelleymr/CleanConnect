# 03 — Architecture: Static Netlify Site + Netlify Functions + Supabase

> Research date: 2026-12-08. Sources are at the bottom. Decisions: D1–D8 in [decisions.md](decisions.md); the no-secret-key choice is explained in [ADR 0001](adr/0001-no-supabase-secret-key.md). Security rules this design follows: [06-security.md](06-security.md). Build order: [07-build-plan.md](07-build-plan.md).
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
    PG[("Postgres + RLS<br/>security definer RPCs<br/>Vault: webhook secret")]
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

**Forbidden (D6): `SUPABASE_SECRET_KEY`, or any other Supabase key that bypasses RLS.** It must not exist in Netlify, the repo, CI or a developer's `.env`. The CI secret scan fails the build if a Supabase secret-key pattern (`sb_secret_`) appears anywhere.

| Name | Reaches the browser? | Netlify scopes | Contexts | Secret |
|---|---|---|---|---|
| `SUPABASE_URL` | **Yes** (build allow-list) | Builds, Functions | All; previews point at the separate preview project (06 §4) | No |
| `SUPABASE_PUBLISHABLE_KEY` | **Yes** (build allow-list) | Builds, Functions | All; one per project | No |
| `STRIPE_PUBLISHABLE_KEY` | **Yes** (build allow-list) | Builds | All; `pk_live_` in Production, `pk_test_` elsewhere | No |
| `VAPID_PUBLIC_KEY` | **Yes** (build allow-list) | Builds, Functions | All | No |
| `STRIPE_SECRET_KEY` | No | Functions | All; live key in Production only | Yes |
| `STRIPE_WEBHOOK_SECRET` | No | Functions | All; one per endpoint and mode. Also stored in Supabase Vault for webhook option B (§5.5) | Yes |
| `ANTHROPIC_API_KEY` | No | Functions | **Production only** | Yes |
| `GITHUB_TOKEN`, `GITHUB_REPO` | No | Functions | **Production only** | Token: yes |
| `CONSOLE_PASSWORD_HASH`, `CONSOLE_SESSION_SECRET` | No | Functions | **Production only** | Yes |
| `CONSOLE_ENABLED` | No | Functions | **Production only** | No |
| `JOB_SIGNING_SECRET` | No | Functions | **Production only** | Yes |
| `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | No | Functions | **Production only** | Private key: yes |
| `ALERT_WEBHOOK_URL` (optional) | No | Functions | **Production only** | Yes |

Not in `.env.example` yet: `JOB_DB_SECRET` (06 §11.3). It is added only when the first scheduled **data** job is approved by the lead; the keep-alive does not need it.

**Decision: the build allow-list (pending `security-expert` review).**
- The build exposes **exactly four** values to the browser bundle: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `STRIPE_PUBLISHABLE_KEY`, `VAPID_PUBLIC_KEY`. All four are public by design: Stripe.js needs the publishable key, and `PushManager.subscribe()` needs the VAPID public key.
- Mechanism: `vite.config.*` reads those four names **by name** and inlines them with `define`. Do not use a `VITE_` prefix or `envPrefix`, which would expose any future variable that happens to match the prefix. A new browser value needs a change to this list, which is a denied path for the Agent Console, plus an Argus review.
- Why not a `/api/config` function: inlining costs nothing per request; a function would spend invocations on every page load.
- Defence in depth: CI fails if `dist/` contains `sb_secret_`, `sk_live_`, `sk_test_`, `rk_live_`, `whsec_`, `sk-ant-`, `github_pat_` or `ghp_` (QA owns the scan). Secrets never get the **Builds** scope, so the build cannot read them even by mistake.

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

The preview context points `connect-src` at the preview Supabase project. Nell decides how (a per-context `_headers` generated at build time, or a placeholder replaced in the build).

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
│   ├── _lib/            # guard.ts, http.ts, ratelimit.ts, console-session.ts, paths.ts, agents.ts
│   ├── quote.ts                     # public, Blobs-throttled
│   ├── bookings-create.ts           # requireUser → create_booking RPC → Stripe
│   ├── bookings-cancel.ts           # requireUser → cancel RPC → Stripe (Penny)
│   ├── stripe-webhook.ts            # exception: Stripe signature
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

### Function inventory

Every route runs the guard in §5.2 unless the **Auth** column says otherwise. Bodies are JSON and validated with a schema before use. Money is integer cents.

| Route | File (type) | Auth | Rate limit | Request | Success response |
|---|---|---|---|---|---|
| `POST /api/quote` | `quote.ts` (sync) | **None (public).** No sign-in (spec §3.1) | Blobs `rate-limits`: 20 per 10 min and 200 per day per hashed IP | `{ service, zip, beds, baths, addons: string[] }` | `200 { price_cents, booking_fee_cents, total_cents, currency: "usd", price_version }` |
| `POST /api/bookings-create` | `bookings-create.ts` (sync) | `requireUser` (getClaims) | Blobs: 10 per hour per user | `{ property_id, service, scheduled_at, addons: string[], draft_id }` | `201 { booking_id, status: "requested", price_cents, booking_fee_cents, total_cents, stripe: {...} }` (the Stripe part is Penny's) |
| `POST /api/bookings-cancel` | `bookings-cancel.ts` (sync) | `requireUser` (getClaims) | Blobs: 10 per hour per user | `{ booking_id }` | `200 { booking_id, status: "cancelled", charge_cents }` (Penny) |
| `POST /api/stripe-webhook` | `stripe-webhook.ts` (sync) | **Exception:** Stripe signature (§5.5) | None (Stripe is the caller) | Raw body + `Stripe-Signature` | `200 { received: true }` |
| `POST /api/agent-chat` | `agent-chat.ts` (streaming) | `requireUser` (**getUser**) + `requireRole('super_admin')` + console cookie + CSRF | **Netlify rule 1: 10 per 60 s** per IP+domain; Blobs: 30 per hour per user, daily token budget | `{ agent, messages[] }` | `200` `text/event-stream`: `data: {"text":...}` … `data: {"done":true,"stop_reason":...}` |
| `/api/console/:action` and `/api/console/:action/:id` | `console.ts` (sync router) | `requireUser` (**getUser**) + `requireRole('super_admin')` + console cookie (except `login`) + CSRF on POST | **Netlify rule 2: 30 per 60 s** per IP+domain; Blobs counters per action (below) | See the console actions table | See below |
| (internal) `agent-job-background` | `agent-job-background.ts` (background) | **Exception:** HMAC `x-job-sig` = HMAC(`JOB_SIGNING_SECRET`, jobId), only `console.ts` can mint it after its own guard | n/a | `{ jobId }` | `202` (progress in Blobs `agent-jobs`) |
| (scheduled `@daily`) | `keepalive.ts` (scheduled) | **Exception:** no user; calls `public.keepalive()` as `anon` (§5.5) | n/a | none | logs ok / fail only |

Planned for the payments phase (Penny designs): pro onboarding (Stripe Account Link), capture after completion, the pre-visit hold. Status changes that need **no** third-party call (pro accepts, pro starts the job) are plain RPC calls from the browser (`accept_job`, `start_job`); they need no function.

**Console actions** (one function, so one Netlify rule covers the password form and Approve; 06 §9.2):

| Action | Method | Console cookie | Extra checks | Request | Response |
|---|---|---|---|---|---|
| `login` | POST | Not yet (this creates it) | Origin + `Sec-Fetch-Site`; Blobs: 5 password failures per 15 min per user **and** per IP, then 15 min lockout | `{ password }` | `200 { csrf, idle_expires_at, absolute_expires_at }` + `Set-Cookie: __Host-cc_console=...` |
| `logout` | POST | Yes | CSRF | `{}` | `204`; `sid` added to the revoked list; cookie cleared |
| `session` | GET | Yes | — | — | `200 { user_id, idle_expires_at, absolute_expires_at, approvals_left_today, deploys_this_month }` |
| `agents` | GET | Yes | — | — | `200 { agents: [{ name, description, model, personality }] }` |
| `agent-job` | POST | Yes | CSRF; Blobs: 10 jobs per day | `{ agent, task, resume_job_id? }` | `202 { job_id }` |
| `job/:id` | GET | Yes | — | — | `200 { status, events[], proposal_id?, updated_at }` (`stalled` if running and `updated_at` > 2 min old) |
| `proposal/:id` (proposal-get) | GET | Yes | — | — | `200 { id, summary, base_sha, status, files: [{ path, action, diff }] }` (diff is text; the UI escapes it) |
| `approve/:id` | POST | Yes | CSRF; path policy re-checked; stale-base check; Blobs: **5 approvals per day**; deploy counter (warn 15, block 18 per month) | `{}` | `200 { commit_sha, commit_url }` |
| `reject/:id` | POST | Yes | CSRF | `{ reason? }` | `200 { status: "rejected" }` |

**Error codes** (every function, body `{ "error": "<code>" }`, never a stack trace or upstream error text):

| Status | Codes | Client does |
|---|---|---|
| 400 | `invalid_input` | Fix the form (field errors come from client-side validation, not from the server message) |
| 401 | `no_token`, `invalid_token`, `console_session_required` (+ `WWW-Authenticate: Bearer`) | Refresh the session once and retry once; then sign in (or console login) again |
| 403 | `forbidden`, `csrf_failed` | Do not retry. Show "You don't have access" (EN/ES) |
| 404 | `not_found` (also returned when RLS hides the row: an RPC or `PATCH` touching 0 rows is not success) | Show not found |
| 409 | `invalid_transition`, `slot_unavailable`, `stale_proposal`, `already_committed` | Reload state |
| 422 | `zip_not_served`, `service_unavailable` | Explain (EN/ES) |
| 429 | `rate_limited`, `approvals_exhausted`, `deploy_budget_blocked` (+ `Retry-After`) | Wait |
| 503 | `disabled` (kill switch), `auth_unavailable` (Supabase Auth unreachable: fail closed) | Show "temporarily unavailable" |
| 500 | `internal` | Show a generic error; the function logs a request id, never the body or token |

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
  B->>A: signInWithOAuth({provider:'google', redirectTo:/auth/callback?next=…})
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
| **Sign up** | `signUp({ email, password, options: { emailRedirectTo: origin + "/auth/callback?next=…", captchaToken, data: { locale } } })` | "Check your email" screen; `session` is `null` | Never put a role in `data`; the trigger ignores it. Same screen for an existing email (no enumeration). Password: 12+ characters with lower, upper and digit (06 §5). Turnstile token required |
| **Confirm email** | The link goes through Supabase's verify step, then to `/auth/callback?code=…`; the page calls `exchangeCodeForSession(code)` and removes the code with `history.replaceState` | `next` (validated) or Home | The email is confirmed **before** the redirect. If the exchange fails because the link was opened in another browser (or in Safari instead of the installed iOS PWA, which has separate storage), show "Your email is confirmed. Log in to continue" (EN/ES), not an error. Expired link: "This link has expired" + resend |
| **Log in** | `signInWithPassword({ email, password, options: { captchaToken } })` | `next` or the role's home | One generic message for wrong email or password. `email_not_confirmed` → the S6 screen with "Send the confirmation again" (`resend`). Map 429 / `over_*_rate_limit` to calm EN/ES text |
| **Google (PKCE)** | `signInWithOAuth({ provider: "google", options: { redirectTo: origin + "/auth/callback?next=…" } })`; no extra scopes | `/auth/callback` exchanges the code as above | Code is single-use, valid 5 minutes, same browser. `?error=access_denied` → "You cancelled…" (EN/ES). Linking to an existing email account is Supabase's automatic linking on verified emails only (06 §7) |
| **`/auth/callback` `next` guard** | — | — | Accept `next` only if it is a same-origin path starting with a single `/` (not `//`, not `/\`); else Home. Prevents open redirects |
| **Forgot** | `resetPasswordForEmail(email, { redirectTo: origin + "/auth/reset", captchaToken })` | Neutral "If that email has an account, we sent a link" | Same message for unknown and Google-only accounts. Email link lifetime 900 s (06 §6) |
| **Reset** | `/auth/reset?code=…` → `exchangeCodeForSession(code)` → `replaceState` → form → `updateUser({ password })` → `signOut({ scope: "others" })` | Signed in, success message | Same-browser rule as above; on failure offer "Send a new link". No third-party scripts on `/auth/*` except Turnstile; `Referrer-Policy: no-referrer` |
| **Refresh** | supabase-js refreshes the access token itself (`autoRefreshToken`) | — | Before each `/api` call take the token from `getSession()` (refreshes when expired). On a `401 invalid_token` from a function, call `refreshSession()` **once** and retry **once**; then send the user to log in. Functions never refresh tokens. Refresh-token rotation and reuse detection stay on |
| **Log out** | "Log out" button: `signOut({ scope: "local" })`. Account settings: "Log out of all devices": `signOut({ scope: "global" })`. After reset: `scope: "others"` | Public home; private caches and IndexedDB cleared on `SIGNED_OUT` | **Always pass the scope**: supabase-js defaults to `global`. A super_admin first calls `POST /api/console/logout` (needs the token), then `signOut`. Offline log-out behaviour must be verified by Vera (spec S3) |

`onAuthStateChange` drives the UI; compare the user id before reacting, because `SIGNED_IN` also fires on tab focus. The role shown in the UI (tab bar, Agents entry) is read from `profiles` and is **cosmetic**: every function and RPC checks again on the server.

### 5.2 The function auth guard: `requireUser` and `requireRole`

Owner of the code: `supabase-auth-engineer` (Vera) for `_lib/guard.ts`, `agent-console-engineer` (Linus) for the console additions. Shape (from 06 §11.2):

```ts
// netlify/functions/_lib/guard.ts — shape only
type Verify = "claims" | "user";
export async function requireUser(req: Request, verify: Verify): Promise<Caller> {
  const token = bearer(req);                                   // only from Authorization: Bearer
  if (!token) throw http(401, "no_token");
  const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {   // NEW client per request
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const who = verify === "user" ? await sb.auth.getUser(token) : await sb.auth.getClaims(token);
  if (isNetworkError(who.error)) throw http(503, "auth_unavailable");   // fail closed
  if (who.error) throw http(401, "invalid_token");
  // also assert aud = "authenticated" and iss = `${SUPABASE_URL}/auth/v1`
  const { data } = await sb.from("profiles").select("role").eq("id", userId(who)).maybeSingle();
  return { sb, userId: userId(who), role: data?.role ?? null };       // role read fresh, under RLS
}
export function requireRole(caller: Caller, role: "super_admin" | "pro"): void {
  if (caller.role !== role) throw http(403, "forbidden");               // no row → null → 403
}
```

**Order in every handler** (the same order everywhere, so reviews are mechanical):

1. **Kill switch** (console routes only): Blobs `console-flags.enabled` and `CONSOLE_ENABLED`; off → `503 disabled`. No other work is done.
2. **Auth:** `requireUser(req, "claims")` for ordinary routes; `requireUser(req, "user")` for every super_admin route (Agents data, chat, jobs, proposals, Approve, console login). `getUser()` asks Supabase Auth, so it catches signed-out, deleted and banned users that a still-valid JWT would hide for up to an hour.
3. **Role:** `requireRole(caller, "super_admin")` where needed. The role comes from `public.profiles`, read **on this request** with the caller's own client. Never from `user_metadata`, a JWT claim, the request body or a cache.
   - Console routes then verify the `__Host-cc_console` cookie: signature, `exp`, idle time, `sid` not revoked, and **`cookie.sub === caller.userId`**; then CSRF on POST. Missing or expired cookie → `401 console_session_required`; CSRF failure → `403 csrf_failed`.
4. **Rate limit:** Blobs counters keyed by the **verified** user id (the Netlify rules already limit by IP before the function runs).
5. **Validation:** schema-check the body. Unauthenticated callers never see validation errors.
6. Do the work as the user: RLS-protected queries, or the narrow RPC.

**401 vs 403:** 401 means "we don't know who you are" (no token, bad or revoked token, missing console second factor); the client may refresh and retry once. 403 means "we know who you are and the answer is no"; the client never retries.

**Warm instances are shared between users:** no module-level Supabase client, no module-level role or user cache, no memoised guard. Caching the JWKS public keys is fine. A unit test calls the guard twice in one process with two different users (06 F4).

### 5.3 Booking flow (no secret key)

A browser that holds the user's token can call PostgREST directly with the same key the Functions use. So **the function is not the wall; Postgres is.** The design:

- `authenticated` has **no insert, update or delete grant on `public.bookings`**, only `select` (with the "parties read bookings" policy). There is no insert policy. A direct `POST /rest/v1/bookings` fails with `42501`, whatever `price_cents` it carries.
- Bookings are created only by **`public.create_booking(...)`**, a `security definer` RPC, which computes the price itself from a price table in integer cents.
- Prices live in **`public.service_prices`** (reference data, public: anon and authenticated may `select` active rows; nobody may write through the API; the lead changes them by migration). **`public.quote_price(...)`** is a `security invoker`, `stable` SQL function that both the quote and `create_booking` use, so the quoted price and the charged price cannot drift.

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
  P->>P: auth.uid() not null; property owned by caller; read beds/baths from the property row; quote_price(); insert status 'requested'
  P-->>C: {booking_id, price_cents, booking_fee_cents, total_cents}
  C->>S: create the payment object with the amounts FROM THE RPC, metadata.booking_id, idempotency key = booking_id (Penny)
  C->>P: rpc attach_payment(booking_id, stripe_id) as the user
  C-->>B: 201 {booking_id, amounts, Stripe client secret}
```

**`create_booking` contract** (Rowan writes the SQL, Argus reviews against the 06 §13 checklist):

```sql
public.create_booking(p_property_id uuid, p_service text, p_scheduled_at timestamptz, p_addons text[])
  returns table (booking_id uuid, price_cents int, booking_fee_cents int, total_cents int)
  language plpgsql security definer set search_path = ''
-- revoke all on function ... from public, anon, authenticated; grant execute ... to authenticated;
```
1. `auth.uid()` null → raise `not_authenticated` (`28000`).
2. The property must exist **and** `owner_id = auth.uid()`; else raise `not_found` (the same error for "not yours", so nothing leaks).
3. `p_service` and every add-on must be active rows in `public.service_prices`; `p_scheduled_at` must be in the bookable window (rules from Marco/Penny); else `invalid_input`.
4. **Size comes from the property row** (`beds`, `baths`, `sq_ft`), never from the caller.
5. `price_cents := public.quote_price(...)`; `booking_fee_cents := greatest(round(price_cents * 0.07), 500)::int`; `commission_cents := round(price_cents * 0.13)`. All `int`; all `check (... >= 0)`. The exact rounding rule, the Plus 3% fee and the 10% top-rated commission (known only when a pro accepts) are **Penny's** to specify; `accept_job` may recompute the commission.
6. Insert with `status = 'requested'`, `customer_id = auth.uid()`; return only the four values above.

**`attach_payment(booking_id, stripe_id)`:** callable by `authenticated`; only the booking's customer, only while `status = 'requested'` and no Stripe id is stored yet. A user can call it directly with a made-up id, so it must never be trusted alone: the webhook RPC (§5.5) only moves a booking forward when the **Stripe-signed** event's `metadata.booking_id` equals the booking and its amount equals `total_cents`. Penny may prefer to have the function write the id inside a different RPC; the invariant stays.

**pgTAP tests (Tessa):** direct insert into `bookings` → `42501`; direct `update bookings set price_cents` → `42501`; `create_booking` for someone else's property → `not_found`; `create_booking` ignores any price input (there is none) and matches `quote_price`; anon → `42501`.

**What the quote route protects, honestly:** `quote_price` is executable by `anon`, so anyone can also call it straight through Supabase REST with the public key. The Blobs throttle on `/api/quote` protects our **function invocations and credits**, not the database. That is acceptable: the data is public, the function is read-only and cheap, and Supabase applies its own limits. If abuse shows up, revoke `anon` execute and require sign-in for exact quotes (a product decision for Marco).

Later steps (pro accepts, job starts, completion with photos, capture, payouts, cancellation fees) are Penny's design. Each follows the same rule: status changes through one narrow RPC per business action (`accept_job`, `start_job`, `complete_job`, `cancel_booking`), and Stripe calls only from a function that holds the user's token.

### 5.4 Realtime
Clients subscribe to `bookings` changes. RLS applies to Realtime as well, so a user only receives rows they can select.

### 5.5 Exceptions: functions without a user token

| Function | How it is trusted instead | Database access | Status |
|---|---|---|---|
| **Stripe webhook** | **Option B (06 §14):** the function does an early check of the `Stripe-Signature` with `STRIPE_WEBHOOK_SECRET` (cheap rejection), then passes the **raw body** and the header to `public.apply_stripe_event(raw text, sig text)`. That `security definer` RPC reads the webhook secret from **Supabase Vault**, recomputes HMAC-SHA256 with **pgcrypto**, compares safely (HMAC both values under a random key), rejects timestamps more than **300 s** old, stores the event id so each event is applied **once**, and then makes only the allowed forward status change for the booking that already stores that Stripe id, after checking `metadata.booking_id` and the amount. It never trusts amounts from the payload to set money columns | `anon` executes that one RPC (on the named exception list of the 06 §13 catch-all test) | **OPEN: needs the lead's approval** (decisions.md). Fallback: option C, defer. A secret key for the webhook is rejected |
| **Scheduled keep-alive** | Nothing to trust: it calls `public.keepalive()`, a `security invoker` function that returns `1` and reads no table; `execute` granted to `anon` | None beyond a trivial query, enough to keep the Free project from pausing | Decided |
| Scheduled data jobs (reminders, nightly sync, the pre-visit Stripe hold) | One narrow `security definer` RPC per job that checks HMAC(`JOB_DB_SECRET`, timestamp) from Vault and rejects timestamps older than 300 s (06 §11.3) | Only that job's action | **OPEN, per job:** the lead approves each one. Not built yet |
| Background agent job | HMAC-signed trigger from `console.ts`, which ran the full super_admin guard | No Supabase access needed | Decided |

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
