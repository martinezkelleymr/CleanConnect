# CleanConnect: Project Guide for Claude Code

CleanConnect is a South Florida cleaning marketplace (Miami-Dade, Broward, Palm Beach). Homeowners, Airbnb/STR hosts, landlords, property managers and investors book vetted cleaning pros.

## Fixed decisions (see `docs/decisions.md`)
- **PWA on Netlify:** a static front end, plus **Netlify Functions** for Claude, GitHub and other server-side calls. **No other servers.**
- **Supabase (Free plan):** the browser and the Netlify Functions use only the project URL and the **publishable key**, with **RLS on every table**. There is **no secret key and no `service_role` anywhere** (D6): each function builds a client per request with the publishable key plus the caller's `Authorization: Bearer` token, so writes run as the user under RLS or through narrow `security definer` RPCs.
- **Agent Console:** Approve **commits straight to `main`**, which triggers a Netlify deploy.
- **Netlify Free plan:** about 20 deploys a month, 2 code-based rate-limit rules, a 15-minute limit for background functions. Batch changes.
- **GitHub:** a fine-grained personal access token for this repository only (Contents write, no Workflows).

Changing a fixed decision needs the project lead's approval and a new entry in `docs/decisions.md`.

## Docs
`docs/README.md` is the index. Read the relevant doc before working: business model (01), PWA (02), architecture (03), Agent Console (04), testing and accessibility (05), decisions, expert roster.

Models, first names and personalities: `docs/agent-brains.md`.

## Agent knowledge
Each agent has `knowledge/<agent-name>/` with `docs/` (notes from the official documentation, each with its source link) and `examples/` (worked examples; runnable ones pass `knowledge/run-all.sh`). Every agent reads its folder before answering and prefers it over memory. `agent-builder` owns `knowledge/**`; the Agent Console cannot edit it.

## The agent team
The team is defined in `docs/expert-roster.md` and built as project subagents in `.claude/agents/`, with project skills in `.claude/skills/`. Each agent preloads its skills through the `skills:` field.

| Agent | Role |
|---|---|
| `orchestrator` (**Conrad**) | Runs the team: plans, delegates, routes hand-offs, enforces the Definition of Done |
| `agent-builder` (**Ada**) | Meta agent: builds and improves the agents and skills |
| `software-architect` (**Lloyd**) | System design, boundaries, ADRs |
| `supabase-integration-expert` (**Rowan**) | Schema, RLS, Storage, Realtime |
| `supabase-auth-engineer` (**Vera**) | Sign-in flows (email + Google), `profiles.role`, auth RLS, the function auth guard |
| `pwa-mobile-expert` (**Piper**) | Front end, manifest, service worker, offline, install, push |
| `security-expert` (**Argus**) | Threat modeling, reviews, console security; signs off sensitive changes |
| `agent-console-engineer` (**Linus**) | Agent Console: Claude API + GitHub commits from Netlify Functions |
| `ui-designer-apple-liquid-glass` (**Sable**) | Apple-inspired liquid-glass visual design system |
| `ux-designer-apple-hig` (**Wren**) | Flows per Apple HIG, accessibility, EN/ES content |
| `qa-engineer` (**Tessa**) | Tests and the go/no-go call |
| `netlify-engineer` (**Nell**) | netlify.toml, functions config, env vars, Blobs, deploys, Free-plan credits |
| `payments-engineer` (**Penny**) | Stripe Connect: fees, holds, payouts, disputes, webhooks |
| `product-strategist` (**Marco**) | Business model, pricing, fees, requirements, metrics |
| `growth-marketer` (**Sol**) | Go-to-market coach: investor pitch, customer messaging and channels, cleaning-pro recruiting. Uses Marco's numbers, never changes prices or fees |

### How the team works
- **The orchestrator runs the experts in parallel.** It splits a goal into independent tasks and starts one subagent per task, all in the same message, so they work at the same time. Each task gets files that no other parallel task changes. Dependent tasks run in order.
- **Agents hand work to each other through the orchestrator.** Experts cannot spawn or call other agents (`disallowedTools: Agent`). An expert finishes with a hand-off report ("needs X from Y"). The orchestrator delegates that to Y with the needed context and passes the result back.
- **Reviews before approval:** `security-expert` signs off on sensitive changes (auth, data, payments, functions, console, agents). `qa-engineer` gives a go/no-go. Every agent applies the `definition-of-done` skill.
- **Skill ownership:** each skill has one owner agent with the final say (see the matrix in `docs/expert-roster.md`).

### Starting work with the team
- For multi-area goals, run the orchestrator as the main agent: `claude --agent orchestrator`. In that mode its `Agent(...)` tool list limits it to the team's agents. Or, in a normal session, ask Claude to "use the orchestrator subagent". A subagent can spawn nested subagents up to three levels below the main conversation.
- For a single-area task, you can call one expert directly (e.g. "use the supabase-integration-expert to add a reviews table").
- Changes to `.claude/**` go to `agent-builder` and get a security review. The Agent Console cannot edit these files.

### Notes on the agent files
- `personality` is a custom frontmatter field shown by the Agent Console. Claude Code ignores unknown fields, so each personality is also written in the agent's prompt body.
- Validate after editing: `claude plugin validate .claude/agents` and `claude plugin validate .claude/skills`.
- Never set `disable-model-invocation: true` on a skill that an agent preloads; preloading would stop working.

## Conventions
- TypeScript for functions and shared libraries; ES modules; money in integer cents; EN and ES strings for all user-facing text.
- Never put secrets in the repo, `netlify.toml` or the client bundle. Secret names are listed in `.env.example`; values live in Netlify env vars with the Functions scope.
- Tests: Vitest, pgTAP (RLS), Playwright (iPhone/Pixel/desktop) with axe, Lighthouse CI. No real Claude, GitHub or Stripe calls in CI.
