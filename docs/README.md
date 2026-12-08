# CleanConnect — Research and Design Docs

CleanConnect is a mobile-friendly, installable web app (PWA) for **South Florida** (Miami-Dade, Broward, Palm Beach). It lets homeowners, Airbnb/STR hosts, landlords, property managers and real estate investors find and book reliable cleaning professionals.

**Stack:** a static site on **Netlify**, plus **Netlify Functions**, plus **Supabase** (Free plan: Postgres, Auth, Storage). The browser **and** the Netlify Functions use only the Supabase **project URL and publishable key**; Row Level Security is on for every table. **There is no Supabase secret key anywhere** (D6): each function acts as the signed-in caller, and money, status and role columns change only through narrow `security definer` RPCs in Postgres. Sign-in is Supabase Auth (email + password and Google, D7). Third-party secrets (Stripe, Anthropic, GitHub) live only in Netlify Functions environment variables.

These docs give the expert agent team its context. The team itself lives in `.claude/agents/` and `.claude/skills/`; see [`CLAUDE.md`](../CLAUDE.md). Research date: **2026-12-08**. Each file lists its sources at the end.

| # | Doc | What it answers |
|---|---|---|
| 01 | [Business model](01-business-model.md) | Services and local pricing, commissions and booking fees, memberships, unit economics per booking, LTV vs CAC, 3-year projection, $750k pre-seed ask at a $6M cap, competitors (Turno, Handy, Thumbtack, Homeaglow), risks |
| 02 | [PWA installability](02-pwa-installability.md) | What makes the app installable on iPhone and Android, manifest and service worker strategy, iOS Web Push, when to wrap with Capacitor |
| 03 | [Architecture](03-architecture.md) | Static Netlify + Functions + Supabase with no secret key: keys, Free-plan limits, schema and RLS policies, function limits (60 s / 15 min), env vars and the build allow-list, the `ignore` rule, Blobs, `netlify.toml`, function inventory and error codes, auth flows, the function guard (`requireUser` / `requireRole`), the booking flow through `create_booking`, and the webhook and scheduled exceptions |
| 04 | [Agent Console](04-agent-console.md) | A `/console` page, for `super_admin` only, that lists `.claude/agents`, chats through a Netlify Function, and commits agent-proposed changes to GitHub only after **Approve**. Covers the `super_admin` gate, the console password as a second factor (D8), cookie and CSRF, the canonical path policy, the two Netlify rate-limit rules, 5 approvals a day, the three-layer kill switch, and long jobs via background functions + Blobs |
| — | [Decision log](decisions.md) | Fixed decisions: PWA on Netlify with no other servers, Approve commits straight to `main`, Netlify Free plan, fine-grained PAT, how the agent team works, no Supabase secret key (D6), Supabase Auth and roles (D7), the console second factor (D8), and the open items waiting for the lead |
| — | [ADRs](adr/) | Architecture decision records. [0001: no Supabase secret key](adr/0001-no-supabase-secret-key.md), [0002: Stripe webhook verified in a Netlify Function](adr/0002-stripe-webhook-verification.md) |
| — | [Expert agent roster](expert-roster.md) | The 14 agents that design, build, test, deploy and run CleanConnect, with a skill matrix showing the owner and the sharers of each skill |
| — | [Agent knowledge](../knowledge/README.md) | Per-agent reference notes from the official docs (with source links) and tested worked examples |
| — | [Agent brains](agent-brains.md) | Each agent's first name, model (and why), personality and knowledge folder |
| — | [Specs](specs/) | Feature requirements with user stories and acceptance criteria. [Auth requirements](specs/auth-requirements.md): roles, what needs sign-in, stories S1–S8, metrics, EN/ES copy notes, open questions |
| 05 | [Testing and accessibility](05-testing-accessibility.md) | Test pyramid (Vitest, pgTAP RLS tests, Playwright mobile E2E, PWA checks, Lighthouse CI, secret scans) and WCAG 2.2 AA plan, including bilingual (EN/ES) needs |
| 06 | [Security](06-security.md) | Sign-in and roles under D6/D7/D8: STRIDE threat model and findings, `super_admin` grant/audit/revoke, redirect allow-list, password policy on Free, email confirmation and PKCE reset, Google linking, Turnstile, rate limits, PWA sessions and CSP, CSRF, the per-request function guard, the security-definer RPC checklist, the Stripe webhook under D6 |
| 07 | [Build plan](07-build-plan.md) | Ordered phases with an owner, an exit test and the blocking open questions for each: accounts and setup → schema and RLS → auth UI → the function guard → the console gate → payments |

## Key decisions at a glance

1. **Go to market through STR hosts and property managers first.** They have the highest LTV:CAC (~14x modeled) and frequent turnovers they cannot skip. Homeowner recurring plans come second.
2. **Take rate: 20%** (7% customer booking fee + 13% pro commission). **No lead fees for pros.** Subscriptions are for retention: Plus at $12/mo, Host plan at $10 per property per month, Pro Boost at $29/mo.
3. **PWA first, Capacitor later** (once pros need background location or an App Store listing).
4. **Browser → Supabase directly** for anything RLS can protect. **Netlify Functions** handle third-party calls (Stripe, Claude, GitHub) and the Agent Console. **No Supabase secret key exists (D6):** functions act as the caller, and money, status and role columns are written only by narrow `security definer` RPCs (bookings only through `create_booking`, which prices in integer cents from the price table). Roles are granted only by the lead in the SQL editor.
5. **Agent Console:** only `super_admin` can open it, with the console password as a second factor (D8). Agents can only *propose* changes. A human approves (at most 5 a day), then a single atomic commit goes to `main`, and Netlify redeploys (decision D2). The GitHub token is fine-grained (D4) for this one repository, with Contents write and no Workflows permission. A server-side path policy blocks agents from changing infrastructure, functions, the database, sign-in code (`src/auth/**`) or their own prompts.
6. **Netlify Free plan (D3):** background functions are included; the 2 code-based rate-limit rules go to agent chat and the console router (everything else, including the public quote, uses Blobs counters); credits are capped (about 20 deploys a month), so batch agent changes and skip builds for files that do not ship.
7. **Sign-in (D7):** Supabase Auth with email + password (email confirmation on, custom SMTP required) and Continue with Google (PKCE). Quotes need no sign-in; sign-in comes at the pay step. Every function verifies the token and reads the role fresh on every request.
8. **Netlify time limits:** use streaming for chat (≤ 60 s), and a background function (≤ 15 min) with job state in Netlify Blobs (strong consistency) for multi-step agent work.
9. **Before taking real payments:** move Supabase to Pro (a Free project pauses after 1 week without activity) and get legal and tax advice (contractor classification; Florida tax on nonresidential cleaning).

## Official documentation used
- Supabase: https://supabase.com/docs (API keys, RLS, pricing, testing)
- MDN Progressive Web Apps: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps (manifest, installability, service workers)
- Netlify: https://docs.netlify.com (functions, background and streaming limits, environment variables, Blobs, build hooks)
- Claude API: https://platform.claude.com/docs (Messages API, models, tool use, streaming, refusals and fallback)
- GitHub REST API: https://docs.github.com/rest (repository contents, Git database, fine-grained PAT permissions)
