# CleanConnect

CleanConnect is a South Florida cleaning marketplace (Miami-Dade, Broward and Palm Beach). Homeowners, Airbnb and short-term-rental hosts, landlords, property managers and investors book vetted cleaning professionals.

It is an installable PWA: a static front end on Netlify, Netlify Functions for server-side calls (Stripe, Claude, GitHub), and Supabase (Free plan) for Postgres, Auth and RLS. There are no other servers. The browser and the functions use only the Supabase project URL and the publishable key. There is no Supabase secret key anywhere.

Design docs: [docs/README.md](docs/README.md). Project rules for agents: [CLAUDE.md](CLAUDE.md). Setup guide for the project lead (noindex): [/guide/](guide/index.html).

## Pages

| Path | What it is |
|---|---|
| `/` | Home and quote |
| `/pros/` | For cleaning professionals |
| `/services/` | Services and prices |
| `/book/` | Booking (signed-in flow at pay step) |
| `/bookings/` | Customer bookings. Refreshes by polling (no Realtime yet) |
| `/how-it-works/` | How it works |
| `/resources/` | Resources |
| `/auth/*` | Sign-in, sign-up, forgot and reset password, Google callback, check-email |
| `/account/` | Account (no-store) |
| `/console/` | Agent Console, `super_admin` only, noindex. Its Agents page. `/agents/` redirects here (301) |
| `/guide/` | Setup guide for the project lead, noindex |
| `/offline/` | Offline page (service worker fallback) |
| `/pro/` and `/pro/apply/` | For cleaning professionals: the pro area and the application form. Both are built. The area refreshes by polling (no Realtime yet) |

## Local setup

Requires Node 22 (see `.nvmrc` and `engines`).

```sh
npm ci                      # install exact dependencies from package-lock.json
npm run dev                 # Vite dev server. Vite reads no .env file: export SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in your shell
npm run build               # the full pipeline: agent bundle, vite build, service worker stamp, dist/_headers, module-graph check, secret scans
npx vitest run              # unit and function tests (no real Claude, GitHub or Stripe calls)
npx playwright test --trace off   # E2E on iPhone, Pixel and desktop projects; builds and serves on port 4173
supabase/tests/run-local.sh       # pgTAP RLS tests on a throwaway Postgres 16 (needs PostgreSQL 16, pgTAP and pg_prove)
```

Without `SUPABASE_URL`, the site builds and runs, but sign-in and data show "not available". Other checks: `npm run typecheck`, `npm run scan`.

## Deploy to Netlify

From `netlify.toml`:

- Build command `npm run build`, publish directory `dist`, functions in `netlify/functions`, Node 22.
- Continuous deployment from `main`. A push to `main` is a production deploy.
- Free plan: about 20 production deploys a month (300 credits, 15 per deploy). The site pauses when credits run out. Batch changes.
- The `ignore` command skips the build when only `docs/`, `knowledge/`, `.claude/`, `CLAUDE.md`, `README.md`, `.env.example`, `tests/` or `supabase/` change.
- **Stale agents bundle (docs/06 Z8).** A skipped build leaves `_generated/agents.json` (built from `.claude/` and `knowledge/`) at the old version. Keep the skip, for the deploy budget. After any security-relevant change to `.claude/**` or `knowledge/**`, trigger one build by hand (the build hook, or Trigger deploy, then Deploy site, in the Netlify UI). After removing a secret or unsafe text from those folders, rotate the secret first, then trigger the build.
- Rollback: in the Netlify UI, Deploys, publish an earlier deploy (instant). Then fix forward with a new commit.

**Checks on a deploy preview** (replace `<preview-url>`). Previews use test or dev values, and the console returns 503 there.

```sh
curl -sI https://<preview-url>/agents/        # expect 301 with location: /console/
curl -sI https://<preview-url>/              # expect content-security-policy with default-src 'self'
curl -sI https://<preview-url>/console/      # expect the stricter console CSP (trusted-types 'none', require-trusted-types-for),
                                             # x-robots-tag: noindex, nofollow, cache-control: no-store, cross-origin-opener-policy: same-origin
curl -sI https://<preview-url>/manifest.webmanifest   # expect content-type: application/manifest+json
```

The two CSP blocks are written by `scripts/build-headers.mjs` into `dist/_headers`: one for `/*` and one for `/console/*`. All other headers are in `netlify.toml`.

## Environment variables

Names are in `.env.example`. Values go only in the Netlify UI or CLI, never in the repo, `netlify.toml` or the browser bundle. Secrets use the **Functions** scope and "Contains secret values". Example:

```sh
netlify env:set NAME "value" --scope functions --secret
```

| Name | Scope | Context | Secret | Required |
|---|---|---|---|---|
| `SUPABASE_URL` | builds, functions | all | no | Required |
| `SUPABASE_PUBLISHABLE_KEY` | builds, functions | all | no | Required |
| `VAPID_PUBLIC_KEY` | builds, functions | all | no | Optional (push off without it) |
| `STRIPE_PUBLISHABLE_KEY` | builds | all | no | Phase 5 (payments) |
| `STRIPE_DB_SECRET` | functions | all | yes | Phase 5. HMAC key, 64 lowercase hex characters. Not a Stripe key |
| `STRIPE_SECRET_KEY` | functions | all | yes | Phase 5 |
| `STRIPE_RESTRICTED_KEY` | functions | all | yes | Phase 5 (read-only `rk_`) |
| `STRIPE_WEBHOOK_SECRET` | functions | all | yes | Phase 5 |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | functions | all | yes | Phase 5 |
| `CONSOLE_ENABLED` | functions | production | no | Optional. Must be exactly `true`; anything else disables the console |
| `ANTHROPIC_API_KEY` | functions | production | yes | Optional. Without it the Agents page is read-only and spends $0 |
| `GITHUB_TOKEN` | functions | production | yes | Optional. Without it Approve is unavailable. Fine-grained PAT, this repo only, Contents read and write, no Workflows, 90 days or less |
| `GITHUB_REPO` | functions | production | no | Optional. Needed with `GITHUB_TOKEN` (`owner/name`) |
| `GITHUB_API_URL` | functions | production | no | Optional. Leave unset in production |
| `CONSOLE_PASSWORD_HASH` | functions | production | yes | Optional. Unset means console login is refused. Make it with `node scripts/hash-console-password.mjs` |
| `CONSOLE_COOKIE_SECRET` | functions | production | yes | Optional. Unset means the console is disabled |
| `JOB_SIGNING_SECRET` | functions | production | yes | Optional. Unset means console jobs are disabled |
| `CONSOLE_DAILY_BUDGET_CENTS` | functions | production | no | Optional. Integer US cents, default `150` |
| `CONSOLE_DAILY_TOKEN_BACKSTOP` | functions | production | no | Optional. Default `1000000` tokens |
| `VAPID_PRIVATE_KEY` | functions | production | yes | Optional. Never set in previews |
| `VAPID_SUBJECT` | functions | production | no | Optional (`mailto:` or `https:` URL) |
| `ALERT_WEBHOOK_URL` | functions | production | yes | Optional. The URL carries a channel token |

**Caution (docs/06 §22, Z1).** Until the job kill-switch fix is verified, do not set `ANTHROPIC_API_KEY`, `JOB_SIGNING_SECRET` and `CONSOLE_ENABLED=true` together. Set `JOB_SIGNING_SECRET` only after Argus re-reviews the job kill switch.

Never add the Supabase secret key variable or any `service_role` key (decision D6, [ADR 0001](docs/adr/0001-no-supabase-secret-key.md)).

## Supabase setup (production and preview are separate projects)

1. **Auth > URL Configuration.** Site URL `https://<production domain>`. Redirect URLs, exact, lowercase, no wildcards and nothing else: `https://<production domain>/auth/callback` and `https://<production domain>/auth/reset`. Previews use the second project (docs/06 F1).
2. **Auth > Providers > Google.** Enable it with the Google OAuth client. The client secret lives only in the Supabase dashboard.
3. **Migrations.** Apply `supabase/migrations/20261210100300_booking_expiry.sql`, `20261210100400_provider_model.sql` and `20261210100500_service_areas_seed.sql` in that order, through the CLI (`supabase link`, then `supabase db push`). Run this only after the read-only pre-flight checks:
   - For `20261210100400`, run both queries in [ADR 0003 §12.4](docs/adr/0003-provider-model.md). Each must return 0 before you apply it to a project that has data.
   - Confirm with `supabase migration list` that `20261210100000` to `20261210100200` are already applied. The `db push` must not rerun them.
   - Keep the `private` schema out of the Data API's exposed schemas (Dashboard, Data API). `supabase/config.toml` leaves it out on purpose.
   - After `20261210100400` is applied, run this check. It must return exactly one row (docs/06 §22, Z4; the migration's pg_cron block can fail silently):
     ```sql
     select jobname from cron.job where jobname='cleanconnect-prune-counters';
     ```
     If it returns no row, schedule the job by hand with the same name, schedule and function as the migration:
     ```sql
     select cron.schedule('cleanconnect-prune-counters', '17 4 * * *', 'select private.prune_counters()');
     ```
4. **JWT signing keys.** Follow [docs/runbooks/jwt-signing-keys.md](docs/runbooks/jwt-signing-keys.md) on both projects: confirm the ES256 key is current, disable the legacy API keys, then revoke the legacy JWT secret after the wait it describes.
5. **Make the super_admin.** Sign up and sign in once so the account exists, then grant the role in the SQL editor, following [docs/06-security.md §3](docs/06-security.md). Roles are set only by SQL; no app path grants them. The console then asks for your console password on top of the Supabase sign-in (there is no authenticator step).

## Payments stay off

Payments are off until the go-live script runs. The lead runs it only after phase 5 is signed off, following [docs/specs/booking-expiry.md §7](docs/specs/booking-expiry.md). Do not run it earlier, and do not set the live Stripe values outside Production.

## CI

No CI workflow is committed yet (there is no `.github/` folder). When one is added, it must set `permissions: contents: read`, use no secrets, and make no real Claude, GitHub or Stripe calls. Those are stubbed in tests (see [docs/05-testing-accessibility.md](docs/05-testing-accessibility.md)).

## More

- [docs/README.md](docs/README.md): the design docs index, decisions and ADRs.
- [/guide/](guide/index.html): the setup guide for the project lead (noindex).
- [knowledge/README.md](knowledge/README.md): per-agent reference notes.
