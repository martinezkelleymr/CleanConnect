---
name: system-architecture
description: "CleanConnect system architecture: static Netlify front end + Netlify Functions + Supabase, no other servers. Use when deciding where logic runs, designing a feature end-to-end, or writing an ADR."
---

# System architecture

## Fixed (see docs/decisions.md)
- PWA on Netlify: a static front end and Netlify Functions. **No other servers.**
- Supabase Free: the browser uses only `SUPABASE_URL` + the publishable key (`sb_publishable_...`), with RLS on every table. The secret key (`sb_secret_...`) is used only inside functions.
- Netlify Free plan. Approve in the Agent Console commits straight to `main`. GitHub access is a fine-grained PAT.

## Where does this logic run?
| Put it in… | When |
|---|---|
| Browser → Supabase directly | Reads and writes that RLS can fully protect (own profile, own properties, reading your own bookings, reviews) |
| Synchronous Netlify Function (≤ 60 s) | Needs a secret, a trusted calculation (price, fee, commission), a write to protected columns, or a third-party API (Stripe, Claude, GitHub) |
| Streaming function (≤ 60 s, 20 MB) | Token-by-token responses (agent chat) |
| Background function (≤ 15 min, returns 202) | Long jobs (multi-step agent work, bulk iCal sync). State lives in Netlify Blobs |
| Scheduled function | Supabase keep-alive, nightly sync, reminders |
| Netlify Blobs | Small server-side state not suited to Postgres: job status, rate-limit counters, proposals, audit log |

## Rules
- Money, status and trust columns (`price_cents`, `status`, `rating`, `background_check_status`, `stripe_account_id`) are written only by functions.
- Functions verify the Supabase user from the `Authorization: Bearer` access token; never trust IDs sent in the request body.
- The service worker never caches Supabase or `/api/*` responses.
- Keep Free-plan budgets in mind: Supabase pauses after 7 idle days and holds 500 MB; Netlify has 300 credits/month (~20 deploys).

## ADRs
Write `docs/adr/NNNN-title.md` with these sections: Context, Decision, Consequences, Alternatives. Link it from `docs/decisions.md` if it changes a fixed decision; that needs the project lead's approval.

Reference: `docs/03-architecture.md`.
