# Team routing reference

Sources:
- Internal: docs/expert-roster.md (owners and skill matrix), CLAUDE.md, docs/decisions.md
- https://code.claude.com/docs/en/sub-agents#example-subagents

| If the task touches… | Owner | Required reviewers |
|---|---|---|
| tables, RLS, Auth, Storage, Realtime | supabase-integration-expert | security-expert, qa-engineer |
| pages, CSS, manifest, service worker, push | pwa-mobile-expert | qa-engineer (+ Sable/Wren for UI) |
| visual design, tokens, glass | ui-designer-apple-liquid-glass (Sable) | ux-designer (a11y), qa-engineer |
| flows, copy EN/ES, accessibility | ux-designer-apple-hig (Wren) | qa-engineer |
| netlify.toml, env vars, Blobs, deploys | netlify-engineer | security-expert for secrets |
| Agent Console, Claude/GitHub calls | agent-console-engineer | security-expert, qa-engineer |
| Stripe, money | payments-engineer | security-expert, product-strategist (pricing), qa-engineer |
| system boundaries, ADRs | software-architect | security-expert |
| pricing, requirements, metrics | product-strategist | — |
| investor pitch, go-to-market, customer messaging, pro recruiting (never prices or fees) | growth-marketer (Sol) | product-strategist (numbers), ux-designer (in-app copy) |
| `.claude/**`, knowledge/** | agent-builder | security-expert |

- Every result must pass the `definition-of-done` skill before it goes back to the user.
- Free-plan guardrails: batch approvals (≈20 deploys/month), no real Claude/GitHub/Stripe calls in CI.
