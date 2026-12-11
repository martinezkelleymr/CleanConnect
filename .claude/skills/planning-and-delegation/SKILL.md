---
name: planning-and-delegation
description: "Break a CleanConnect goal into ordered, testable tasks with one owner each, and route them to the right expert subagent, in parallel where possible. Use when starting any feature, fix or release."
---

# Planning and delegation

## Plan
1. Restate the goal and its acceptance criteria in 1–3 lines. If a fixed decision in `docs/decisions.md` blocks it, stop and say so.
2. Split the work into tasks of ~1–2 hours. Each task gets **one owner** (the agent that owns the skill in `docs/expert-roster.md`), its inputs, its outputs, and the files it may touch.
3. Mark the dependencies. Tasks with no dependency between them run **in parallel**.
4. Give parallel tasks **sets of files that don't overlap**, so two agents never edit the same file at the same time.

## Delegate
- Send one Agent call per task. Put independent tasks in the **same message** so they run at the same time.
- Each delegation prompt must stand alone: the goal, the relevant decisions, the files to read, the files the agent may change, the expected output format, and the Definition of Done.
- Experts don't call each other. When an expert's output says "needs X from Y", pass it on to Y yourself, along with the context Y needs.

## Standard routing
| Work | Owner | Usually also involve |
|---|---|---|
| Requirements, pricing, business rules | product-strategist | ux-designer-apple-hig |
| Investor pitch, go-to-market, customer messaging, pro recruiting (never prices or fees) | growth-marketer | product-strategist (numbers), ux-designer-apple-hig (in-app copy) |
| System design, boundaries, ADRs | software-architect | security-expert |
| Database tables, RLS, storage | supabase-integration-expert | security-expert, qa-engineer |
| Sign-in, sign-up, password reset, Google, `profiles.role`, function auth guard | supabase-auth-engineer | supabase-integration-expert, security-expert, qa-engineer |
| Pages, manifest, service worker, offline | pwa-mobile-expert | ui-designer-apple-liquid-glass, ux-designer-apple-hig |
| Visual design | ui-designer-apple-liquid-glass | ux-designer-apple-hig |
| Flows, a11y, EN/ES copy | ux-designer-apple-hig | qa-engineer |
| Netlify config, functions infra, deploys | netlify-engineer | security-expert |
| Agent Console, Claude API, GitHub commits | agent-console-engineer | security-expert, netlify-engineer |
| Payments | payments-engineer | security-expert, supabase-integration-expert |
| Tests, go/no-go | qa-engineer | — |
| Agent or skill definitions | agent-builder | security-expert |

## Track
Keep a short plan in the conversation: each task with its owner and its status (todo / doing / done / blocked). Re-plan when a task is blocked.
