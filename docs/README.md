# CleanConnect — Research and Design Docs

CleanConnect is a mobile-friendly, installable web app (PWA) for **South Florida** (Miami-Dade, Broward, Palm Beach). It lets homeowners, Airbnb/STR hosts, landlords, property managers and real estate investors find and book reliable cleaning professionals.

**Stack:** a static site on **Netlify**, plus **Netlify Functions**, plus **Supabase** (Free plan: Postgres, Auth, Storage). The browser uses only the Supabase **project URL and publishable key**; Row Level Security is on for every table. Secret keys live only in Netlify Functions environment variables.

These docs give the expert agent team its context. The team itself lives in `.claude/agents/` and `.claude/skills/`; see [`CLAUDE.md`](../CLAUDE.md). Research date: **2026-12-08**. Each file lists its sources at the end.

| # | Doc | What it answers |
|---|---|---|
| 01 | [Business model](01-business-model.md) | Services and local pricing, commissions and booking fees, memberships, unit economics per booking, LTV vs CAC, 3-year projection, $750k pre-seed ask at a $6M cap, competitors (Turno, Handy, Thumbtack, Homeaglow), risks |
| 02 | [PWA installability](02-pwa-installability.md) | What makes the app installable on iPhone and Android, manifest and service worker strategy, iOS Web Push, when to wrap with Capacitor |
| 03 | [Architecture](03-architecture.md) | Static Netlify + Functions + Supabase: keys, Free-plan limits, schema and RLS policies, function limits (60 s / 15 min), env vars, Blobs, `netlify.toml`, repo layout, data flows |
| 04 | [Agent Console](04-agent-console.md) | A `/console` page that lists `.claude/agents`, chats through a Netlify Function, and commits agent-proposed changes to GitHub only after **Approve**. Covers the password gate, fine-grained token, path allow-list, rate limits, and long jobs via background functions + Blobs |
| — | [Decision log](decisions.md) | Fixed decisions: PWA on Netlify with no other servers, Approve commits straight to `main`, Netlify Free plan, fine-grained PAT, and how the agent team works |
| — | [Expert agent roster](expert-roster.md) | The 13 agents that design, build, test, deploy and run CleanConnect, with a skill matrix showing the owner and the sharers of each skill |
| — | [Agent knowledge](../knowledge/README.md) | Per-agent reference notes from the official docs (with source links) and tested worked examples |
| — | [Agent brains](agent-brains.md) | Each agent's first name, model (and why), personality and knowledge folder |
| 05 | [Testing and accessibility](05-testing-accessibility.md) | Test pyramid (Vitest, pgTAP RLS tests, Playwright mobile E2E, PWA checks, Lighthouse CI, secret scans) and WCAG 2.2 AA plan, including bilingual (EN/ES) needs |
| 06 | [Security](06-security.md) | Sign-in and roles under D6/D7/D8: STRIDE threat model and findings, `super_admin` grant/audit/revoke, redirect allow-list, password policy on Free, email confirmation and PKCE reset, Google linking, Turnstile, rate limits, PWA sessions and CSP, CSRF, the per-request function guard, the security-definer RPC checklist, the Stripe webhook under D6 |

## Key decisions at a glance

1. **Go to market through STR hosts and property managers first.** They have the highest LTV:CAC (~14x modeled) and frequent turnovers they cannot skip. Homeowner recurring plans come second.
2. **Take rate: 20%** (7% customer booking fee + 13% pro commission). **No lead fees for pros.** Subscriptions are for retention: Plus at $12/mo, Host plan at $10 per property per month, Pro Boost at $29/mo.
3. **PWA first, Capacitor later** (once pros need background location or an App Store listing).
4. **Browser → Supabase directly** for anything RLS can protect. **Netlify Functions** handle prices, payments, admin and the Agent Console. Money and status columns are written only by functions.
5. **Agent Console:** agents can only *propose* changes. A human approves, then a single atomic commit goes to `main`, and Netlify redeploys (decision D2). The GitHub token is fine-grained (D4) for this one repository, with Contents write and no Workflows permission. A server-side path allow-list blocks agents from changing infrastructure, functions or their own prompts.
6. **Netlify Free plan (D3):** background functions are included; there are 2 code-based rate-limit rules; credits are capped (about 20 deploys a month), so batch agent changes and skip docs-only builds.
7. **Netlify time limits:** use streaming for chat (≤ 60 s), and a background function (≤ 15 min) with job state in Netlify Blobs (strong consistency) for multi-step agent work.
8. **Before taking real payments:** move Supabase to Pro (a Free project pauses after 1 week without activity) and get legal and tax advice (contractor classification; Florida tax on nonresidential cleaning).

## Official documentation used
- Supabase: https://supabase.com/docs (API keys, RLS, pricing, testing)
- MDN Progressive Web Apps: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps (manifest, installability, service workers)
- Netlify: https://docs.netlify.com (functions, background and streaming limits, environment variables, Blobs, build hooks)
- Claude API: https://platform.claude.com/docs (Messages API, models, tool use, streaming, refusals and fallback)
- GitHub REST API: https://docs.github.com/rest (repository contents, Git database, fine-grained PAT permissions)
