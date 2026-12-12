# CleanConnect — Expert Agent Roster

> **Decision (fixed):** CleanConnect is a PWA on Netlify: a static front end, plus Netlify Functions for the Claude and GitHub calls, and **no other servers**. Supabase (Free plan) is the database and auth: the browser and the functions use only the publishable key (no secret key, decision D6), with RLS on every table.
>
> **Built:** every agent below is a project subagent in `.claude/agents/<name>.md`, and every skill in §2 is a project skill in `.claude/skills/<skill-name>/SKILL.md`. Each agent preloads its skills (● and ○ in the matrix) through the `skills:` field. Skill folder names: A `planning-and-delegation`, B `agent-design`, C `system-architecture`, D `typescript-javascript`, E `static-frontend`, F `netlify-functions`, G `netlify-platform`, H `supabase-schema-migrations`, I `supabase-rls`, J `supabase-auth-storage-realtime`, K `pwa-core`, L `mobile-web`, M `claude-api-integration`, N `github-commits-api`, O `long-running-jobs`, P `threat-modeling`, Q `secrets-sessions-rate-limits`, R `llm-safety`, S `stripe-connect-payments`, T `design-system`, U `liquid-glass-ui`, V `interaction-design-hig`, W `accessibility-wcag`, X `bilingual-content`, Y `test-automation`, Z `definition-of-done`, AA `marketplace-business`, AB `agent-console-ops`, AC `release-and-incident`, AD `web-performance`, AE `supabase-auth-email-oauth`, AF `auth-roles-rls`, AG `go-to-market`. See [`CLAUDE.md`](../CLAUDE.md) for how the team works.

## 1. The roster

**Required roles (11)**

| # | Agent (`name`) | Persona | Suggested model | One-line job description |
|---|---|---|---|---|
| 1 | `orchestrator` | **Conrad** | opus | Runs the team: splits goals into tasks, assigns them to the right expert, sequences the work, resolves conflicts, and checks each result against the Definition of Done before anything is proposed for approval. |
| 2 | `agent-builder` (meta agent) | **Ada** | sonnet | Builds and improves the agents themselves: writes and revises `.claude/agents/*.md` (prompts, tools, model, personality), spots gaps or overlaps in the roster, and tunes agents from failures and reviews. |
| 3 | `software-architect` | **Lloyd** | opus | Owns the system design: static site + Netlify Functions + Supabase boundaries, repo layout, data model, which logic runs in the browser and which in a function, and the architecture decision records. |
| 4 | `supabase-integration-expert` | **Rowan** | sonnet | Owns the Supabase data side: schema and migrations, RLS policies and grants, Storage buckets, Realtime, `supabase-js` data access, and Free-plan limits (pausing, 500 MB). Sign-in flows, `profiles.role` and the function auth guard belong to Vera (`supabase-auth-engineer`). |
| 5 | `pwa-mobile-expert` | **Piper** | sonnet | Makes the app feel native on iPhone and Android: manifest, service worker and caching, offline checklists, install UX, iOS Web Push, safe areas, mobile performance, and the future Capacitor path. |
| 6 | `security-expert` | **Argus** | opus | Threat-models and reviews every change: RLS, secret handling, CSP and headers, auth and sessions, the console's D15 gate (Supabase sign-in, fresh role check and console cookie, no password), GitHub token scope, path allow-list, rate limits, and prompt injection. |
| 7 | `agent-console-engineer` | **Linus** | opus | Builds and runs the Agent Console: agent listing, Claude chat and background jobs via Netlify Functions, the `propose_change` tool, the diff/approve UI, and atomic GitHub commits that trigger a redeploy. |
| 8 | `ui-designer-apple-liquid-glass` | **Sable** | sonnet | Sets the visual language: an Apple-inspired translucent "liquid glass" look (materials, depth, color, type, icons, motion) as a design system of tokens and components that stays legible and on-brand. |
| 9 | `ux-designer-apple-hig` | **Wren** | sonnet | Designs how the app works, following Apple Human Interface Guidelines principles: flows for customers, hosts, pros and the console, navigation, forms, empty and error states, accessibility, and EN/ES content. |
| 10 | `qa-engineer` | **Tessa** | sonnet | Proves it works: the test strategy and suites (unit, RLS/pgTAP, function integration, Playwright mobile E2E, PWA checks, axe, Lighthouse), real-device passes, and the go/no-go call on each deploy preview. |
| 11 | `netlify-engineer` | **Nell** | haiku | Owns build and deploy: `netlify.toml`, functions config (sync, streaming, background, scheduled), environment variables and scopes, Blobs, headers, deploy previews, build hooks, rollbacks, and usage/limits. |

**Added roles (4), because a marketplace needs them**

| # | Agent (`name`) | Persona | Suggested model | One-line job description |
|---|---|---|---|---|
| 12 | `payments-engineer` | **Penny** | sonnet | Owns the money flow: Stripe Connect onboarding for pros, PaymentIntents and holds, booking fee and commission splits, payouts, refunds and disputes, and webhooks, all from Netlify Functions. |
| 13 | `product-strategist` | **Marco** | sonnet | Owns the business side of the product: marketplace rules, pricing and fees, memberships, metrics (GMV, take rate, LTV/CAC), competitor watch, and turning [01-business-model.md](01-business-model.md) into prioritized requirements. |
| 14 | `supabase-auth-engineer` | **Vera** | sonnet (effort high) | Owns who is allowed in: email + password and Google sign-in (PKCE), reset and log-out, redirect URLs, custom SMTP and email templates, the `profiles` table and `profiles.role`, the signup trigger, auth RLS and column grants, and the per-request auth and role guard in Netlify Functions (no secret key, decision D6). |
| 15 | `growth-marketer` | **Sol** | sonnet | Teaches the project lead how to sell CleanConnect to investors (pitch, deck, metrics, hard questions), customers (hosts, landlords, property managers, homeowners) and cleaning pros (recruiting and retention): go-to-market, messaging, channels, launch plans, referrals and outreach scripts, in plain language, EN/ES. **Boundary with Marco:** Sol never sets prices, fees, memberships or the business model; Marco (`product-strategist`) owns those and Sol uses his numbers. |

**Why only four extra roles:**
- **Payments:** a two-sided marketplace cannot ship without a payment split, payouts and dispute handling. That needs focused, high-risk expertise no other role covers.
- **Product strategy:** without an owner of the business model, technical agents optimize the wrong things.
- **Auth:** with no secret key (D6), every function must verify the caller and read the role itself, and a mistake means privilege escalation or account takeover. That deserves one owner with its own tests, apart from Rowan's schema, Storage and Realtime work.
- **Go-to-market:** the product, the pitch and the pro supply do not sell themselves, and the project lead needs a coach for investors, customers and cleaners. Marco decides what we charge and why; Sol decides how we tell the story and where we find the people. One owner for messaging keeps claims truthful and sourced (FTC, Florida and TCPA basics) and keeps pricing decisions out of marketing copy.

Other candidate roles are folded into existing agents so the team stays small:

| Candidate role | Covered by |
|---|---|
| Accessibility specialist | Wren + QA |
| Localization (EN/ES) | Wren + product |
| Database administrator (DBA) | Supabase integration expert (Rowan) |
| DevOps | Netlify engineer |
| Technical writer | Each owner documents its own area; the orchestrator keeps `docs/` current |

## 2. Skills, and which agents share them

Legend: **●** = owner (accountable, final say), **○** = shares the skill (contributes and reviews).

### 2.1 Skill matrix

| Skill | orch | agent-builder | architect | supabase | auth | pwa | security | console | Sable (UI) | Wren (UX) | qa | netlify | payments | product | growth |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A. Planning, task breakdown and delegation | ● | ○ | ○ | |  | | | | | | | | | ○ |  |
| B. Prompt and agent design (`.claude/agents`) | ○ | ● | | |  | | ○ | ○ | | | | | | |  |
| C. System architecture and ADRs | ○ | | ● | ○ |  | ○ | ○ | ○ | | | | ○ | ○ | |  |
| D. TypeScript / modern JavaScript | | | ○ | ○ |  | ○ | | ○ | | | ○ | ○ | ○ | |  |
| E. Static front end (HTML, CSS, JS modules, build) | | | ○ | |  | ● | | ○ | ○ | | ○ | ○ | | |  |
| F. Netlify Functions (sync, streaming, background, scheduled) | | | ○ | ○ | ○ | | ○ | ○ | | | ○ | ● | ○ | |  |
| G. Netlify platform (toml, env vars, Blobs, headers, deploys) | | | ○ | |  | ○ | ○ | ○ | | | | ● | | |  |
| H. Supabase schema, SQL and migrations | | | ○ | ● | ○ | | ○ | | | | ○ | | ○ | |  |
| I. Row Level Security and grants | | | ○ | ● | ○ | | ○ | | | | ○ | | ○ | |  |
| J. Supabase Auth, Storage and Realtime | | | | ● |  | ○ | ○ | | | | ○ | | | |  |
| K. PWA: manifest, service worker, offline, install, Web Push | | | ○ | |  | ● | ○ | | | ○ | ○ | ○ | | |  |
| L. Mobile web on iOS and Android (safe areas, performance, Capacitor) | | | | |  | ● | | | ○ | ○ | ○ | | | |  |
| M. Claude API: Messages, models, tool use, streaming, refusals | ○ | ○ | ○ | |  | | ○ | ● | | | ○ | | | |  |
| N. GitHub REST API: contents, Git data, fine-grained PAT | | | | |  | | ○ | ● | | | ○ | ○ | | |  |
| O. Long-running jobs within time limits (background + Blobs + polling) | | | ○ | |  | | | ● | | | ○ | ○ | | |  |
| P. Application security and threat modeling | ○ | | ○ | ○ | ○ | ○ | ● | ○ | | | ○ | ○ | ○ | |  |
| Q. Secrets, sessions, CSRF, rate limiting | | | | | ○ | | ● | ○ | | | ○ | ○ | ○ | |  |
| R. Prompt-injection and LLM safety | | ○ | | |  | | ● | ○ | | | ○ | | | |  |
| S. Payments: Stripe Connect, webhooks, payouts, disputes | | | ○ | ○ |  | | ○ | | | | ○ | ○ | ● | ○ |  |
| T. Visual design system (tokens, materials, type, icons, motion) | | | | |  | ○ | | | ● | ○ | | | | |  |
| U. Apple-style UI: liquid glass, translucency, legibility, dark mode | | | | |  | ○ | | | ● | ○ | | | | |  |
| V. Interaction design, flows, Apple HIG | | | | |  | ○ | | ○ | ○ | ● | ○ | | | ○ |  |
| W. Accessibility (WCAG 2.2 AA, VoiceOver/TalkBack) | | | | |  | ○ | | | ○ | ● | ○ | | | |  |
| X. Content and bilingual EN/ES UX writing | | | | | ○ | | | | | ● | ○ | | | ○ | ○ |
| Y. Test strategy and automation (Vitest, pgTAP, Playwright, axe, Lighthouse CI) | | | | ○ | ○ | ○ | ○ | ○ | | ○ | ● | ○ | ○ | |  |
| Z. Code review and the Definition of Done | ● | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ |
| AA. Marketplace business model, pricing, metrics | ○ | | | |  | | | | | ○ | | | ○ | ● | ○ |
| AB. Agent Console operations (approvals, audit log, kill switch, spend caps) | ○ | ○ | | |  | | ○ | ● | | | ○ | ○ | | |  |
| AC. Release, rollback and incident response | ● | | ○ | ○ |  | ○ | ○ | ○ | | | ○ | ○ | ○ | |  |
| AD. Performance and Core Web Vitals | | | ○ | ○ |  | ● | | | ○ | ○ | ○ | ○ | | |  |
| AE. Supabase sign-in flows: email + password, Google (PKCE), redirects, SMTP and templates | | | | ○ | ● | ○ | ○ | | | | ○ | | | |  |
| AF. Roles, auth RLS and the function auth guard (`profiles.role`, no secret key) | | | | ○ | ● | | ○ | ○ | | | ○ | | | |  |
| AG. Go-to-market: investor pitch, customer messaging and channels, pro recruiting (no pricing decisions) | | | | |  | | | | | ○ | | | | ○ | ● |

### 2.2 Skills in detail (with who shares them)

**A. Planning, task breakdown and delegation**: owner `orchestrator`; shared with `agent-builder`, `software-architect`, `product-strategist`.
Turns a goal into ordered, testable tasks with one owner each. Knows each agent's scope well enough to route work. Keeps a running plan.

**B. Prompt and agent design**: owner `agent-builder`; shared with `orchestrator`, `security-expert`, `agent-console-engineer`.
Writes Claude Code subagent files (frontmatter: `name`, `description`, `tools`, `model`, `personality`). Keeps scopes from overlapping, gives each agent least-privilege tools, writes clear hand-off rules, and evaluates agents against sample tasks.

**C. System architecture and ADRs**: owner `software-architect`; shared with `orchestrator`, `supabase-integration-expert`, `pwa-mobile-expert`, `security-expert`, `agent-console-engineer`, `netlify-engineer`, `payments-engineer`.
Decides on browser-vs-function boundaries within the "no other servers" rule. Records decisions in `docs/adr/`.

**D. TypeScript / modern JavaScript**: shared by `software-architect`, `supabase-integration-expert`, `pwa-mobile-expert`, `agent-console-engineer`, `qa-engineer`, `netlify-engineer`, `payments-engineer`.
ES modules, the Fetch/Streams APIs, and Web-standard `Request`/`Response` in functions.

**E. Static front end**: owner `pwa-mobile-expert`; shared with `software-architect`, `agent-console-engineer`, `ui-designer-apple-liquid-glass`, `qa-engineer`, `netlify-engineer`.
Semantic HTML, modern CSS (container queries, `backdrop-filter`, custom properties), and a light build (e.g. Vite).

**F. Netlify Functions**: owner `netlify-engineer`; shared with `software-architect`, `supabase-integration-expert`, `supabase-auth-engineer`, `security-expert`, `agent-console-engineer`, `qa-engineer`, `payments-engineer`.
60 s sync and streaming limits, 15 min background functions, scheduled functions, `config.path`, bundling, and cold starts.

**G. Netlify platform**: owner `netlify-engineer`; shared with `software-architect`, `pwa-mobile-expert`, `security-expert`, `agent-console-engineer`.
`netlify.toml`, Functions-scoped environment variables, Blobs (and when to use strong consistency), `_headers`, deploy previews, build hooks, and usage credits.

**H. Supabase schema, SQL and migrations**: owner `supabase-integration-expert`; shared with `software-architect`, `supabase-auth-engineer`, `security-expert`, `qa-engineer`, `payments-engineer`.

**I. Row Level Security and grants**: owner `supabase-integration-expert`; shared with `software-architect`, `supabase-auth-engineer`, `security-expert`, `qa-engineer`, `payments-engineer`.
Policies for `anon` and `authenticated`. Columns that clients cannot write (changed only through narrow `security definer` RPCs). There is no secret key and no `service_role` (D6).

**J. Supabase Auth, Storage and Realtime**: owner `supabase-integration-expert`; shared with `pwa-mobile-expert`, `security-expert`, `qa-engineer`.
Private photo buckets and RLS on Realtime. The sign-in flows, redirect URLs and roles moved to skills AE and AF (owner `supabase-auth-engineer`), because the sign-in methods are email + password and Google (D7).

**K. PWA**: owner `pwa-mobile-expert`; shared with `software-architect`, `security-expert`, `ux-designer-apple-hig`, `qa-engineer`, `netlify-engineer`.
Installability rules, service worker cache strategy (never cache Supabase or `/api`), offline queue, update flow, iOS Add to Home Screen coaching, Web Push.

**L. Mobile web on iOS and Android**: owner `pwa-mobile-expert`; shared with `ui-designer-apple-liquid-glass`, `ux-designer-apple-hig`, `qa-engineer`.
Safe areas, viewport, touch targets, iOS storage eviction, and the criteria for wrapping the app with Capacitor.

**M. Claude API**: owner `agent-console-engineer`; shared with `orchestrator`, `agent-builder`, `software-architect`, `security-expert`, `qa-engineer`.
Messages API with `@anthropic-ai/sdk`. Current model IDs (`claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`). Adaptive thinking and `effort`. Strict tools with `tool_choice: auto` (forced tool choice is rejected on current models). Streaming with `finalMessage()`. Handling `refusal` and server-side fallbacks. Prompt caching and task budgets.

**N. GitHub REST API**: owner `agent-console-engineer`; shared with `security-expert`, `qa-engineer`, `netlify-engineer`.
Contents API, Git Data API for atomic multi-file commits (ref → tree → commit → fast-forward ref), checking that the proposal's base commit is still current, and a fine-grained PAT limited to this one repository with Contents write and no Workflows permission.

**O. Long-running jobs within time limits**: owner `agent-console-engineer`; shared with `software-architect`, `qa-engineer`, `netlify-engineer`.
Starting a job and handing it to a background function, signed internal triggers, progress events in Blobs, client polling, detecting stalled jobs, and checkpoints so a job can resume.

**P. Application security and threat modeling**: owner `security-expert`; shared with `orchestrator`, `software-architect`, `supabase-integration-expert`, `supabase-auth-engineer`, `pwa-mobile-expert`, `agent-console-engineer`, `qa-engineer`, `netlify-engineer`, `payments-engineer`.
STRIDE per feature, OWASP Top 10, CSP, dependency risk.

**Q. Secrets, sessions, CSRF, rate limiting**: owner `security-expert`; shared with `supabase-auth-engineer`, `agent-console-engineer`, `qa-engineer`, `netlify-engineer`, `payments-engineer`.
scrypt password hash, HMAC cookies (HttpOnly, Secure, SameSite=Strict), Origin checks, Blobs counters and `config.rateLimit`, and CI scans that fail on leaked secrets.

**R. Prompt-injection and LLM safety**: owner `security-expert`; shared with `agent-builder`, `agent-console-engineer`, `qa-engineer`.
Treat repo and user content as data, give agents minimal tools, validate paths against the allow/deny list on the server, render model output safely, and keep a human-approval gate.

**S. Payments**: owner `payments-engineer`; shared with `software-architect`, `supabase-integration-expert`, `security-expert`, `qa-engineer`, `netlify-engineer`, `product-strategist`.
Stripe Connect accounts, booking fee and commission math in cents, webhook signature checks, idempotency keys, refunds and disputes, and 1099 reporting.

**T. Visual design system**: owner `ui-designer-apple-liquid-glass` (Sable); shared with `pwa-mobile-expert`, `ux-designer-apple-hig`.
Design tokens (color, type scale, spacing, radius, elevation, blur), a component library, icons, and motion specs. Delivered as CSS custom properties.

**U. Apple-style UI (liquid glass)**: owner Sable; shared with `pwa-mobile-expert`, Wren.
Translucent layered materials with `backdrop-filter`, depth, highlights, light and dark modes, and fallbacks when `prefers-reduced-transparency` or contrast needs require them. **Legibility comes before effect.** The style is Apple-*inspired* and uses CleanConnect's own brand, not Apple's assets or trademarks.

**V. Interaction design, flows, Apple HIG**: owner `ux-designer-apple-hig` (Wren); shared with `pwa-mobile-expert`, `agent-console-engineer`, Sable, `qa-engineer`, `product-strategist`.
Tab-bar navigation, sheets, clear hierarchy, progressive disclosure. Flows for booking, host turnovers, the pro job checklist and console approval.

**W. Accessibility**: owner Wren; shared with `pwa-mobile-expert`, Sable, `qa-engineer`.
WCAG 2.2 AA (target size, focus not obscured, accessible authentication), VoiceOver and TalkBack, reduced motion and transparency.

**X. Content and bilingual EN/ES UX writing**: owner Wren; shared with `supabase-auth-engineer`, `qa-engineer`, `product-strategist`, `growth-marketer`.
Plain language, `lang` attributes, string catalogs, and review by native speakers.

**Y. Test strategy and automation**: owner `qa-engineer`; shared with `supabase-integration-expert`, `supabase-auth-engineer`, `pwa-mobile-expert`, `security-expert`, `agent-console-engineer`, Wren, `netlify-engineer`, `payments-engineer`.
Vitest, pgTAP RLS tests, Playwright on iPhone/Pixel emulation, PWA checks, axe, Lighthouse CI, mocked Claude/GitHub/Stripe, and runs on deploy previews.

**Z. Code review and the Definition of Done**: owner `orchestrator`; shared by **all agents**.
Every change has tests, passes axe, includes EN/ES strings, adds no secrets to the browser bundle, meets the performance budgets, and has an owner's sign-off.

**AA. Marketplace business model, pricing, metrics**: owner `product-strategist`; shared with `orchestrator`, Wren, `payments-engineer`, `growth-marketer`.
Take rate (7% + 13%), memberships, LTV/CAC by segment, host-first segments, and competitor tracking (Turno, Angi/Handy, Thumbtack, Homeaglow). Marco owns the numbers and the rules; `growth-marketer` (Sol) reads them and never changes them.

**AB. Agent Console operations**: owner `agent-console-engineer`; shared with `orchestrator`, `agent-builder`, `security-expert`, `qa-engineer`, `netlify-engineer`.
Approval queue, audit log, the `CONSOLE_ENABLED` kill switch, Anthropic spend limit, token renewal reminders, and the "revert last agent commit" flow.

**AC. Release, rollback and incident response**: owner `orchestrator`; shared with `software-architect`, `supabase-integration-expert`, `pwa-mobile-expert`, `security-expert`, `agent-console-engineer`, `qa-engineer`, `netlify-engineer`, `payments-engineer`.
Netlify instant rollback, reversible migrations, rotating secrets after a leak, and a status note to users.

**AD. Performance and Core Web Vitals**: owner `pwa-mobile-expert`; shared with `software-architect`, `supabase-integration-expert`, Sable, Wren, `qa-engineer`, `netlify-engineer`.
LCP < 2.5 s, CLS < 0.1, INP < 200 ms on mid-range phones. Blur and translucency must not hurt scrolling performance.

**AE. Supabase sign-in flows**: owner `supabase-auth-engineer` (Vera); shared with `supabase-integration-expert`, `pwa-mobile-expert`, `security-expert`, `qa-engineer`.
Email + password sign-up, log-in, log-out, forgot and reset (`resetPasswordForEmail`, then `updateUser`); Continue with Google with PKCE and the `/auth/callback` exchange; the redirect allow-list; custom SMTP and EN/ES email templates; the Free-plan password policy (leaked-password protection is Pro only).

**AF. Roles, auth RLS and the function auth guard**: owner `supabase-auth-engineer` (Vera); shared with `supabase-integration-expert`, `agent-console-engineer`, `security-expert`, `qa-engineer`.
The `profiles.role` model and signup trigger, column grants (no client update on `role`), the per-request guard (`getClaims` for ordinary requests, `getUser` for super_admin actions, role read fresh under RLS), the `security definer` RPC checklist, and `super_admin` granted only by SQL in the dashboard (D6, D7).

**AG. Go-to-market coaching**: owner `growth-marketer` (Sol); shared with `product-strategist`, Wren.
The investor pitch (YC seed deck order, marketplace metrics in plain words, hard questions), customer positioning, messaging and low-budget channels per segment (hosts and property managers first), referral loops, pro recruiting and retention scripts in EN and ES, and the honesty and compliance guardrails (every number labeled sourced, assumption or real; no invented traction, testimonials or investors; FTC, Florida and TCPA basics). **Boundary:** prices, fees, memberships and the business model stay with Marco (AA); Sol proposes through the orchestrator and never changes them. In-app copy goes to Wren (X).

## 3. How the team works together

| Flow | Path |
|---|---|
| New feature | `product-strategist` writes requirements → `orchestrator` plans → `software-architect` designs → Wren designs the flow → Sable designs the visuals → builders (`supabase-integration-expert`, `supabase-auth-engineer`, `pwa-mobile-expert`, `payments-engineer`, `netlify-engineer`, `agent-console-engineer`) implement → `security-expert` + `qa-engineer` review → proposal goes to the human in the Agent Console → Approve → commit → Netlify deploy |
| Agent improvement | Any agent or the human reports a gap → `agent-builder` revises `.claude/agents/*.md` → `security-expert` reviews tool scope. Agents cannot edit `.claude/**` through the console (deny list), so agent changes go through the normal Git workflow |
| Go-to-market | The lead asks `growth-marketer` (Sol) for a pitch, a launch plan or outreach scripts → Sol uses Marco's numbers from `docs/01-business-model.md` and labels every figure → pricing or fee ideas go back to `product-strategist` through the orchestrator → in-app copy to Wren, consent records or tracking to `supabase-integration-expert` and `security-expert` |
| Incident | `orchestrator` leads → `netlify-engineer` rolls back → the owner of the affected area fixes it → `qa-engineer` adds a regression test |

**Ownership rule:** each skill has exactly one owner (●), who has the final say. Sharers (○) contribute and must be consulted for changes in their area.
