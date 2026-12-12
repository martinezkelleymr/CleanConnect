# Agent knowledge

Each agent in `.claude/agents/` has its own folder here. Agents read their whole folder **before answering** and prefer it over memory (see "Before you answer" in each agent file).

```
knowledge/<agent-name>/
  docs/       reference notes taken from the official documentation, each with its source link
  examples/   2–3 small worked examples that show what good looks like (runnable ones have run.sh)
```

| Agent | Docs from | Examples (✓ = runnable and passing) |
|---|---|---|
| orchestrator | Claude Code subagents docs, roster | delegation plan, delegation prompts |
| agent-builder | Claude Code subagents + skills docs, Agent Skills best practices | ✓ agent file + skill file validated with `claude plugin validate`, review checklist |
| software-architect | Netlify Functions/Blobs, Supabase architecture & API keys, ADR practice | ADR (destination charges), design note (job photos) |
| supabase-integration-expert | Supabase RLS, Auth (passwordless, getUser), REST & keys, Storage, Realtime, testing, production checklist; Netlify Functions | ✓ RLS migration tested on PostgreSQL 16, ✓ function verifying the user (mock Auth/REST) |
| supabase-auth-engineer | Supabase Auth: passwords and password security, redirect URLs, sessions and PKCE, JWTs and signing keys, profiles trigger, identity linking, CAPTCHA, rate limits, custom SMTP and templates, Sign in with Google, RLS, supabase-js auth methods | ✓ profiles + signup trigger + select-own RLS + no update on role (PostgreSQL 16, port 54330), ✓ function auth guard (mock fetch, publishable key + Bearer) |
| pwa-mobile-expert | MDN manifest/installable/service worker/caching/viewport, web.dev install, WebKit push | ✓ manifest checker, ✓ service worker offline test in Chromium |
| security-expert | OWASP sessions/CSRF/passwords/Top 10/LLM, Supabase security, GitHub fine-grained tokens | ✓ signed session cookie + login limit + CSRF check (scrypt kept as the restore path), STRIDE model of Approve |
| agent-console-engineer | Claude Messages API, models, streaming, tool use; GitHub contents + Git Data API | ✓ streaming chat via SDK (mock SSE), ✓ path policy, ✓ atomic commit (mock GitHub) |
| ui-designer-apple-liquid-glass | Apple HIG materials/Liquid Glass/color/type/layout; MDN backdrop-filter, media queries | glass CSS, ✓ WCAG contrast checker |
| ux-designer-apple-hig | Apple HIG tab bars/sheets/alerts/entering data/writing/accessibility; WCAG 2.2 | flow spec, ✓ accessible form with axe |
| qa-engineer | Playwright config/projects/emulation/locators/assertions/mocking/a11y; Vitest; LHCI | ✓ Playwright suite on iPhone/Pixel/Desktop with mocks + axe, go/no-go report |
| netlify-engineer | Netlify functions/limits, env vars, Blobs, headers, ignore builds, Free plan credits | ✓ netlify.toml checker, ✓ background job + Blobs progress |
| payments-engineer | Stripe Connect charges/fees, holds, refunds, disputes, webhooks, idempotency | ✓ fee math in cents, ✓ webhook signature verification (stripe SDK, offline) |
| product-strategist | Stripe pricing, market sources, marketplace metrics, user stories/Gherkin | ✓ unit-economics calculator, user story |
| growth-marketer | FTC advertising, endorsement and reviews rules, Florida deceptive-practices and telephone-solicitation law, TCPA/FCC, SEC Rule 506 limits, YC seed-deck template, marketplace metrics | investor pitch outline, 90-day customer launch plan, pro recruitment scripts (EN/ES); ✓ honesty checker (labeled numbers, banned claims, STOP, EN/ES parity) |

## Run the examples
```bash
cd knowledge && npm install && ./run-all.sh
```
No example calls a real Claude, GitHub, Stripe or Supabase API (CI rule). Needs Node 22, PostgreSQL 16 binaries, Playwright Chromium, Python 3.11+ and the Claude Code CLI.

Last full run: 2026-12-11, all 13 runnable example sets passed.

## Maintaining
- Owner: `agent-builder` (changes get a security review, like `.claude/**`).
- Every note keeps its `Source:` link(s). When a source changes, update the note and re-run `./run-all.sh`.
- The Agent Console's path policy treats `knowledge/**` as protected: agents can't rewrite their own knowledge through Approve.
