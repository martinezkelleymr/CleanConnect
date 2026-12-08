# Architecture reference: Netlify (static + Functions) and Supabase

Sources:
- https://docs.netlify.com/build/functions/overview/
- https://docs.netlify.com/build/functions/background-functions/
- https://docs.netlify.com/build/data-and-storage/netlify-blobs/
- https://supabase.com/docs/guides/getting-started/architecture
- https://supabase.com/docs/guides/api
- https://supabase.com/docs/guides/api/api-keys
- https://supabase.com/docs/guides/platform/billing-on-supabase (Free plan quotas)

## Where logic runs (decision D1: no other servers)
| Concern | Runs in | Why |
|---|---|---|
| UI, routing, offline shell | Static assets on Netlify CDN + service worker | cheapest, fastest |
| User-scoped reads/writes | Browser → Supabase REST (PostgREST) with publishable key + user JWT, **guarded by RLS** | no server code, one SQL statement per request |
| Trusted writes, 3rd-party APIs (Claude, GitHub, Stripe) | Netlify Functions that verify the caller's token and write as the user under RLS (or via a narrow `security definer` RPC); third-party secrets in Functions-scoped env vars | secrets never in the browser; no Supabase secret key (D6) |
| Work > 60 s (agent jobs) | Background function (15 min) + Blobs progress | sync functions stop at 60 s |
| Periodic jobs (reminders, cleanup) | Scheduled functions (30 s each) | no cron server |
| Live updates | Supabase Realtime (Postgres Changes, RLS-checked) | no websocket server |
| Files (job photos) | Supabase Storage with RLS on `storage.objects` | |
| Small console state (jobs, proposals, audit) | Netlify Blobs (strong consistency where needed) | not user data |

## Supabase building blocks (architecture page)
Postgres at the core; **PostgREST** (REST API), **GoTrue/Auth** (JWT issuance), **Realtime** (Elixir server streaming WAL changes), **Storage** (S3-compatible, metadata in Postgres), **Edge Functions** (Deno; not used by CleanConnect per D1), all behind the **Kong/API gateway** that checks the API key.

## Free-plan constraints that shape design
- Supabase Free: 500 MB database, 1 GB storage, 5 GB egress, 50k MAU, 2 free projects, **paused after 7 days of inactivity**, no downloadable backups.
- Netlify Free: 300 credits/month (~20 production deploys), 2 code-based rate-limit rules, background functions 15 min.
- Consequences: batch deploys, compress/resize photos client-side, keep a scheduled keep-alive query, own `pg_dump` backups.
