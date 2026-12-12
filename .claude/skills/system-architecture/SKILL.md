---
name: system-architecture
description: "CleanConnect system architecture: static Netlify front end + Netlify Functions + Supabase, no other servers. Use when deciding where logic runs, designing a feature end-to-end, or writing an ADR."
---

# System architecture

## Fixed (see docs/decisions.md)
- PWA on Netlify: a static front end and Netlify Functions. **No other servers.**
- Supabase Free: the browser **and** the functions use only `SUPABASE_URL` + the publishable key (`sb_publishable_...`), with RLS on every table (decision D6). **There is no Supabase secret key and no `service_role` anywhere.** A function builds a client per request with the publishable key plus the caller's `Authorization: Bearer <access_token>`, so its writes run as the user under RLS (or through a narrow `security definer` RPC).
- Netlify Free plan. Approve in the Agent Console commits straight to `main`. GitHub access is a fine-grained PAT.

## Where does this logic run?
| Put it in… | When |
|---|---|
| Browser → Supabase directly | Reads and writes that RLS can fully protect (own profile, own properties, reading your own bookings, reviews) |
| Synchronous Netlify Function (≤ 60 s) | Needs a secret (Stripe, Claude, GitHub), a trusted calculation (price, fee, commission), a write to protected columns (through a narrow RPC that checks `auth.uid()` and the role), or a third-party API |
| Streaming function (≤ 60 s, 20 MB) | Token-by-token responses (agent chat) |
| Background function (≤ 15 min, returns 202) | Long jobs (multi-step agent work, bulk iCal sync). State lives in Netlify Blobs |
| Scheduled function | Supabase keep-alive, nightly sync, reminders |
| Netlify Blobs | Small server-side state not suited to Postgres: job status, rate-limit counters, proposals, audit log |

## Rules
- Money, status and trust columns (`price_cents`, `status`, `rating`, `background_check_status`, `stripe_account_id`) have no client write grant. They change only through a narrow `security definer` RPC (`revoke execute ... from public, anon`; it checks `auth.uid()` and the role inside; `set search_path = ''`) called by a function with the user's token. Only trigger functions (signup trigger, role guard trigger, `role_changes` audit trigger, booking and pro triggers) and private helpers (`booking_rules`, `provider_rules`, `assert_active_pro`; called only by definer code, no client execute) live in the non-exposed `private` schema.
- Functions verify the Supabase user from the `Authorization: Bearer` access token (`getClaims()` for ordinary requests; `getUser()` for super_admin actions) and read the role fresh from `public.profiles` under RLS; never trust IDs sent in the request body. For `super_admin` routes `aal1` is enough (D14: no TOTP; D15: no console password either; the gate is the sign-in, the fresh role and the cookie bound to `sub` and `session_id`, minted by `login` with no body; D14 and D15 hold the paths to turn TOTP and the console password back on before `GITHUB_TOKEN` is set, RG8). Auth design belongs to `supabase-auth-engineer` (skill `auth-roles-rls`). The few callers with no user token each have their own trust path (docs/03 §5.5): the **Stripe webhook** is verified in a Netlify Function and writes only through the narrow `anon` RPC `apply_stripe_event` that checks an HMAC (D9, ADR 0002; a Supabase Edge Function and verifying in SQL were rejected); the scheduled keep-alive reads no table; signed background-job triggers; later data jobs each get one HMAC-checked RPC the lead approves.
- The service worker never caches Supabase or `/api/*` responses.
- Keep Free-plan budgets in mind: Supabase pauses after 7 idle days and holds 500 MB; Netlify has 300 credits/month (~20 deploys).

## ADRs
Write `docs/adr/NNNN-title.md` with these sections: Context, Decision, Consequences, Alternatives. Link it from `docs/decisions.md` if it changes a fixed decision; that needs the project lead's approval.

Reference: `docs/03-architecture.md`.
