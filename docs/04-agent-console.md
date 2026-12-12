# 04 — Agent Console: Chat With the Agent Team and Approve Code Changes

> Research date: 2026-12-08. Sources are at the bottom. This is a **design**; no code exists yet.
> **Decided** ([decisions.md](decisions.md)): Approve commits straight to `main` (D2), Netlify Free plan (D3), fine-grained personal access token (D4), no Supabase secret key (D6), Supabase Auth with `profiles.role` (D7), the session-bound console cookie on top of a `super_admin` session (D8; its console password removed by D15).
> **Lead decisions, 2026-12-08:** every `super_admin` had to verify with an authenticator app (TOTP, `aal2`; closes O1). **Reversed by the lead on 2026-12-12 ([D14](decisions.md)): no TOTP; and by [D15](decisions.md) the same day: no console password. The console needs a Supabase sign-in (`aal1` is enough) and the `super_admin` role, read fresh** (§3, §3.1). Before `GITHUB_TOKEN` is set or payments go live, the console password and TOTP are restored (D15). The Anthropic monthly limit is **$50**, set by the lead in the Anthropic Console as a hard limit (O4, part 1; §3.4). **Lead decisions, 2026-12-10 ([D13](decisions.md)):** the daily Claude budget is 150 cents of estimated spend plus 1,000,000 tokens as a backstop (closes O4, D13.1), the console opens read-only with no `ANTHROPIC_API_KEY` (D13.2), and `docs/06-security.md` is always denied to the console (closes O6, D13.3).
> Security rules this doc follows: [06-security.md](06-security.md) §§9, 11, 12, 16. Function routes and error codes: [03-architecture.md](03-architecture.md) §4. Build order and checklist: [07-build-plan.md](07-build-plan.md) phase 4.

## 1. What it does

A page at `/console` in the deployed app, **only for a signed-in `super_admin`** (role read fresh on every request; no TOTP, D14; no console password, D15):

1. **Lists every agent** in `.claude/agents/*.md`, with its name, model and personality (the Agents page).
2. **Chat with any agent.** Claude is called **only from a Netlify Function**; the Anthropic API key is an environment variable and never reaches the browser.
3. **An agent can propose code changes** (a set of file edits). The user sees a diff and clicks **Approve** or **Reject**. Only on Approve does a function commit the change to GitHub `main`. Netlify's continuous deployment then rebuilds and redeploys the site.

Two functions serve the console, so the two Netlify Free rate-limit rules cover all of it (06 §9.2):

```
Browser /console ── Authorization: Bearer <Supabase access token>  (every request)
                 ── Cookie: __Host-cc_console=…                     (every request after console login)
                 ── X-Console-CSRF: …                                (every request after console login, GET included)
   │
   ├─ POST /api/agent-chat                       agent-chat.ts (streaming, ≤ 60 s)   Netlify rule 1: 10 / 60 s
   └─ /api/console/:action[/:id]                 console.ts (router)                 Netlify rule 2: 30 / 60 s
        ├─ POST login            no password, no body (needs a super_admin session, D15) → signed console cookie + CSRF token
        ├─ POST logout           revoke the console session
        ├─ GET  session          expiry times, approvals left today, deploys this month, AI budget
        ├─ GET  agents           agents.json (generated at build time)
        ├─ POST agent-job        starts agent-job-background (≤ 15 min) → 202 + jobId
        ├─ GET  job/:id          job status and events from Netlify Blobs
        ├─ GET  proposal/:id     proposal + diff
        ├─ POST approve/:id      commits to GitHub → Netlify redeploys
        └─ POST reject/:id
```

Request and response shapes for each action are in [03 §4](03-architecture.md#function-inventory).

## 2. Agent files and the agent list

Claude Code subagents are Markdown files with YAML frontmatter (`name`, `description`, optional `tools`, optional `model`), and the body is the system prompt [C1]. Add one custom frontmatter key, **`personality`**, for the console to display:

```markdown
---
name: pricing-analyst
description: Owns pricing, take rate and unit-economics questions for CleanConnect.
model: sonnet
personality: Numbers-first, blunt, always shows the math and the assumption behind it.
---
You are the pricing analyst for CleanConnect... (system prompt)
```

- At build time, `scripts/build-agents-json.mjs` parses the frontmatter. It writes a **summary** (name, description, model, personality) that the `agents` action serves to a verified `super_admin` only, and it **bundles the full prompts into the functions only**. Use `included_files` in `netlify.toml`, or import a generated module. The summary is not a public static file.
- **Map Claude Code model aliases to API model IDs** on the server:

| Frontmatter `model` | API model ID |
|---|---|
| `opus` / `inherit` / missing | `claude-opus-5-5` |
| `sonnet` | `claude-sonnet-5-5` |
| `haiku` | `claude-haiku-5-5` |
| A full ID (e.g. `claude-fable-5-2`) | Used as-is, if it is on the server's allow-list |

## 3. Who can use the console: the `super_admin` gate

The gate covers **the Agents page data, chat, jobs, proposals and Approve**. Every console request passes all of these, in this order (03 §5.2, 06 §11.2):

1. **Kill switch** (§3.5). Off → `503 disabled`, nothing else runs.
2. **Supabase session, checked with `getUser()`.** The Bearer access token is verified by Supabase Auth on every console request, not just its signature: a signed-out, deleted or banned user is refused at once even though their JWT has not expired. A new Supabase client is built per request with the publishable key and the caller's token. No secret key exists (D6).
3. **Role read fresh:** `select role from public.profiles where id = <user id>` with the caller's client, under RLS, on **this** request. Anything but `super_admin` → `403 forbidden`. No role from the request body, `user_metadata`, a JWT claim or a cache. Demoting the role in the SQL editor stops console access on the next request (06 §3).
4. **Console cookie** (D8, every action except `login`): valid signature, not past `exp`, not idle too long, `sid` not revoked, **`cookie.sub` equals the user id from `getUser()`**, and **`cookie.session_id` equals the token's `session_id` claim** (§3.2). Missing, expired or bound to another session → `401 console_session_required`.
5. **CSRF** on every route after login, GET included (§3.2). Failure → `403 csrf_failed`.
6. **Rate limits and budgets** (Blobs counters keyed by the verified user id, §3.4).
7. **Input validation**, then the work.

**There is no MFA step (D14, 2026-12-12; it superseded the `aal2` step of D10.3).** A Supabase sign-in at `aal1` is enough; the guard does not read `aal`, `amr` or factors to decide (an `aal2` token passes too), and no route returns `mfa_required`. A non-admin always gets `forbidden` at step 3.

The browser hides the Agents entry from other roles, but that is cosmetic; the server checks above are the gate. A signed-out visitor is sent to log in; a signed-in non-admin sees a short "You don't have access" (EN/ES) with no hint of what the page contains (spec S8). A `super_admin` goes straight to the console: the page calls `login` itself, with no password step (§3.1, D15).

### 3.1 No factor on top of the session: no TOTP (D14), no console password (D15)

To reach the console a `super_admin` needs a Supabase sign-in (`aal1` is enough) and the role, read fresh. `login` then mints the console cookie with no further input (D15).

#### The lead's decisions (2026-12-12, [D14](decisions.md) and [D15](decisions.md))

- The lead removed the TOTP requirement of D10.3 (D14), then the console password of D8 (D15), after being told the risk: **anyone holding her Supabase sign-in (her email password or her Google account) can use the console.** Today it is read-only (no `ANTHROPIC_API_KEY`, and no `GITHUB_TOKEN` as far as we know). **Once `GITHUB_TOKEN` is set, that person can approve commits to `main`** (up to 5 a day), which deploy to production.
- **Strongly recommended to the lead:** 2-Step Verification on the Google account and a unique email password for her sign-in (D15). That sign-in is the only thing in front of the console.
- **Restore point (D15):** before `GITHUB_TOKEN` is set, or before payments go live, the console password comes back (D15 restore steps) and TOTP comes back (D14 steps).
- The guard does not check `aal`, `amr` or factors, and no route returns `mfa_required` or `invalid_password` (both codes stay reserved). There are no enroll, challenge or password screens. Authenticators already enrolled may stay; nothing checks them.
- A compromised admin account is handled as an incident: **demote first** in the SQL editor (`403 forbidden` on the next request), delete the user's sessions (`getUser()` then refuses the token, and the cookie is bound to that `session_id`), rotate `CONSOLE_COOKIE_SECRET`, secure the sign-in (new password, Google account checked), check the audit log, and record it in the weekly review (the audit log cannot see a dashboard change). There is no API path for any of this (no secret key, D6).
- The controls that remain (cookie, CSRF, origin checks, kill switch, budgets, 5 approvals a day, the Approve gate with its `committing` lease, at most 2 `super_admin` accounts, the weekly role check) are listed in D15. The earlier TOTP design is in D10.3, and the console-password design is in D8 and in this file's git history before D15.

#### The console cookie (D8, kept)

- **`login` requires a `super_admin` session first.** `POST /api/console/login` runs steps 1–3 above (kill switch, `getUser()`, role read fresh), checks `Origin` and `Sec-Fetch-Site`, and only then mints the cookie and the CSRF token. It reads no body. A non-admin gets `403 forbidden` and no hint that a console exists. An `aal1` session is enough (D14).
- **The cookie is bound to the user and to the Supabase session.** Its signed payload is `{ sid, sub, session_id, iat, last, exp }`. `sub` and `session_id` are copied from the access token at login. On every request `sub` must equal the `getUser()` id, and `session_id` must equal the token's `session_id`. If the user signs in again (a new session), the old cookie no longer matches: the server revokes its `sid`, clears it and returns `401 console_session_required`, and the page calls `login` again. Neither the cookie alone nor the Supabase session token alone reaches Approve: every request needs both. A cookie signed before D14 may still carry an `aal` field; it is ignored and not written back.
- **Since D15 the cookie does not re-authenticate anyone:** a valid Supabase session mints a new cookie with one call, so the 30-minute idle and 8-hour absolute limits bound the cookie, not the person. The cookie still gives the CSRF binding, the revocable `sid` and the session binding.
- `CONSOLE_PASSWORD_HASH` is not read (D15). Every `login` goes to the audit log (`login_ok`, or `login_rate_limited` past 10 per 15 min per user or per IP, §3.4).
### 3.2 Console cookie and CSRF

| Item | Setting |
|---|---|
| Name and flags | `__Host-cc_console`; `Secure; HttpOnly; SameSite=Strict; Path=/`; **no `Domain`** (the `__Host-` prefix requires `Path=/` and no domain) |
| Value | `<base64url payload>.<HMAC-SHA256(CONSOLE_COOKIE_SECRET, payload)>`; payload `{ sid, sub, session_id, iat, last, exp }` |
| Session binding | `sub` and `session_id` come from the access token at login. Each request needs the `getUser()` id and the token's `session_id` to match (no `aal` check, D14). A mismatch revokes `sid`, clears the cookie and returns `401 console_session_required` |
| Idle limit | **30 minutes**: `now - last > 30 min` → `401 console_session_required`. Each accepted request re-signs the cookie with a new `last` |
| Absolute limit | **8 hours** from `iat` (`exp`), never extended |
| Logout | `POST /api/console/logout` adds `sid` to the revoked list (Blobs `console-sessions`, strong consistency) and clears the cookie. The UI then signs out of Supabase with an explicit scope |
| CSRF (every console route after login, GET included: CL-5, W2-2c) | **`X-Console-CSRF`** = HMAC(`CONSOLE_COOKIE_SECRET`, `"csrf." + sid`), returned by `login` and kept in page memory only (never in storage), is required on **every** request that carries a console session, whatever the method. Also **`Sec-Fetch-Site`** must be `same-origin` when present, and on `POST` **`Origin`** must equal the site URL (reject if missing). Only `login`, which has no session yet, skips the token (it still needs `Origin` and `Sec-Fetch-Site`) |

`CONSOLE_COOKIE_SECRET` is the name in `.env.example` (earlier drafts called it `CONSOLE_SESSION_SECRET`). Bearer-token routes are not CSRF-prone on their own (a browser never adds the `Authorization` header by itself), and every console request also needs the Bearer token, so a forged cross-site request already fails at step 2. The cookie defences are there because the cookie is the one ambient credential.

### 3.3 Other controls

| Control | Design |
|---|---|
| **No secrets in the browser** | The browser only receives agent summaries, streamed text, diffs and job status. `ANTHROPIC_API_KEY`, `GITHUB_TOKEN` and the console secrets have the Functions scope and the **Production context only**, so deploy previews have no console (it returns 503 there). Responses never echo env values. Logs redact the `Authorization` header, cookies and token patterns. There is no Supabase secret key to leak (D6). |
| **GitHub token** | A **fine-grained personal access token**: **Only select repositories → this one repository**, **Contents: Read and write**, Metadata: Read (mandatory), **no Workflows permission**, expiration ≤ 90 days, renewed on a calendar reminder [G1][G2]. Without the Workflows permission, GitHub itself refuses changes to `.github/workflows/*`: updating workflow files needs Contents **and** Workflows write [G2]. |
| **Path policy** | §3.6. Checked on the server when a proposal is saved **and** again at commit. |
| **Human approval** | The model only *proposes*. Its tool writes a pending proposal to Blobs. It cannot commit. Approve is a separate POST that passes the whole gate (§3) and is idempotent: a proposal's status goes `pending` → `committed` exactly once, using strong consistency. |
| **Stale-base check** | A proposal records the `main` commit SHA it was based on and each file's blob SHA. On approval, if any target file changed on `main` since then, the approval is rejected (`409 stale_proposal`, "regenerate against the latest code"). This avoids silent overwrites. |
| **Prompt-injection hygiene** | Repo content and user text given to the agent are *data*. The agent has no tools beyond `read_file` (allow-listed paths only), `list_files` and `propose_change`. There is no shell and no network. The UI renders model output as escaped text or sanitized Markdown, never raw `innerHTML`. The diff view flags new `localStorage`, `fetch(`, `sb-` key access and new external URLs (06 §16). |
| **Audit** | Each console login (`login_ok`), chat start, job, proposal, approve/reject, commit SHA and kill-switch change is appended to the `audit` Blobs store (timestamp, user id, IP hash, agent, files) and kept 12 months. Never secrets, tokens or personal data. |
| **Indexing and caching** | `/console/*` sends `X-Robots-Tag: noindex` and `Cache-Control: no-store`, and a tighter CSP (no Stripe, no Turnstile, `frame-src 'none'`). The service worker never caches `/api/*`. |

### 3.4 Rate limits and budgets

| Limit | Where | Value |
|---|---|---|
| **Netlify rule 1** | `agent-chat` function config, `/api/agent-chat` | **10 requests per 60 s** per IP + domain |
| **Netlify rule 2** | `console` router config, `/api/console/:action` | **30 requests per 60 s** per IP + domain |
| Console logins (cookie mints) | Blobs | **10 per 15 min per user and per IP** → `429 rate_limited` (D15; replaces the password-failure lockout of 5 per 15 min, which comes back with the password, D15 restore steps) |
| Chat messages | Blobs | 30 per hour per user |
| Background agent jobs | Blobs | 10 per day |
| **Approvals** | Blobs | **At most 5 per day** (America/New_York day) → `429 approvals_exhausted` |
| Deploys | Blobs | Warn at 15, block at 18 per month (`429 deploy_budget_blocked` unless the lead overrides) |
| Anthropic tokens, daily | Blobs (`budgets`) | Daily budget (D13.1): **150 cents of estimated spend** per America/New_York day, with **1,000,000 tokens** as a backstop → `429 token_budget_exhausted`. `max_tokens` 4,000 for chat, 16,000 for proposals |
| **Anthropic spend, monthly** | Anthropic Console | **$50 a month, a hard limit, approved and set by the lead** (2026-12-08) → `429 budget_reached` |

The two Netlify rules run before the function, so floods cost no function time. Blobs counters run after auth, so they count verified users and an attacker cannot burn someone else's budget. All return `429` with `Retry-After`.

#### Anthropic spend: what happens at the limit

The $50 limit is enforced by Anthropic, not by our code. Our counters only make it less likely that we reach it.

1. **The API refuses.** At a spend limit we set, Anthropic returns **HTTP 400 `invalid_request_error`**, and the message starts with "You have reached your specified API usage limits" [A1]. (The tier's own cap returns 429 with `error.details.error_code: "enforced_spend_limit_reached"`, SDK class `Anthropic.EnforcedSpendLimitReachedError` [A1][A2]. Our $50 is far below that cap, but handle it the same way.)
2. **The function detects it in one place** (`isBudgetError()` in `_lib/console/claude.ts`): either of the two cases above. No error code exists yet for our own limit, so the 400 case matches the start of the message. It is covered by a unit test. Any other error stays `agent_error`, which is still safe.
3. **Nothing is retried in a loop.** The SDK does not retry a 400, and its retries for a 429 are capped at 2. On a budget error our code does not retry at all: chat ends the stream with `{"error":"budget_reached"}`. A background job stops, saves its checkpoint and ends with `status:"error"` and code `budget_reached`. The job loop never tries the next step.
4. **The function sets a flag** in Blobs `budgets` (`anthropic_blocked_until` = 00:00 UTC on the 1st of next month, when access normally resumes) and writes one audit entry. While the flag is set, chat and job starts return `429 budget_reached` with `Retry-After` **before** calling Claude. If the lead raises the limit early, they clear the flag with the Netlify CLI.
5. **The console shows it** and disables Send and Start job. It does not retry by itself:
   - EN: "Budget reached. The monthly AI limit is used up. Chat and agent jobs are paused until {date}. Approve, Reject and Revert still work."
   - ES: "Presupuesto alcanzado. Se agotó el límite mensual de IA. El chat y las tareas de los agentes están en pausa hasta el {date}. Aprobar, Rechazar y Revertir siguen funcionando."
   - Daily budget, EN: "Today's AI budget is used up. Chat and agent jobs resume after midnight (New York time)." ES: "Se agotó el presupuesto de IA de hoy. El chat y las tareas de los agentes vuelven después de la medianoche (hora de Nueva York)."

Approve, Reject and Revert call only GitHub, so they keep working at the limit.

**Numbers to watch.** At Opus 5.5 prices ($4 in / $20 out per million tokens), 1,000,000 tokens a day costs about $4–$20. So $50 can be used up in 3 to 13 busy days, and the monthly limit will usually bind before the daily budget. The `session` action shows tokens used today and an **estimated** spend this month in integer cents (from `usage` × a price table). The Anthropic Console stays the source of truth. The lead closed this with D13.1: the daily budget is 150 cents of estimated spend (31 × $1.50 stays under the $50), with 1,000,000 tokens a day as a backstop.

```ts
// rate-limit rule in code (one per function; the Free plan allows two in total)
export const config: Config = {
  path: ["/api/console/:action", "/api/console/:action/:id"],
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
```

### 3.5 Kill switch: three layers (fastest first)

1. **Provider revoke** (seconds, no deploy): revoke the GitHub PAT in GitHub; disable the Anthropic API key in the Anthropic Console. Approve and chat then fail closed.
2. **Blobs flag** (seconds, no deploy): set `console-flags` → `enabled = false` with the Netlify CLI. Every console function reads it first (strong consistency) and returns `503 disabled`. A running background job reads it before each Claude call and stops with code `disabled` (§5). The flag reads as **on** only when the key is absent, `true` or `{"enabled": true}`; any other value, or a read error, is off (fail closed). To turn the console back on, delete the key or set it to `true`.
3. **Env + redeploy** (minutes, costs one deploy): `CONSOLE_ENABLED=false` in the Production context, then redeploy. Only the exact value `"true"` is on. A running job keeps the env it started with, so use layer 2 to stop jobs that are already running.

A fourth lever is always available: demote the lead's role or delete their sessions in the SQL editor (06 §3). After an incident, follow the release-and-incident skill.

### 3.6 Canonical path policy

**The code is the source of truth:** `netlify/functions/_lib/console/paths.ts` (its twin, `knowledge/agent-console-engineer/examples/02-path-policy.mjs`, holds the same lists; `tests/unit/console-paths.test.ts` row PP10 compares them). This section summarizes it; if they differ, `paths.ts` wins and this section is the bug.

Deny always wins. Checked when a proposal is saved **and** again at commit, case-insensitively for the deny list. Normalize each path first and reject `..`, absolute paths, backslashes, NUL bytes, invisible and bidi characters, `%2e`/`%2f` encodings, symlinks, paths over 300 characters and non-UTF-8 content. Limits: **≤ 20 files and ≤ 200 KB per proposal**.

**Allow:**
- `src/**`
- under `public/`, only static file types (CL-3): `png jpg jpeg gif webp avif ico woff woff2 ttf otf webmanifest txt`. No `.html`, `.htm`, `.xhtml`, `.svg` or `.xml`: each can carry script when served from our origin.
- top-level `*.html`
- `styles/**`
- `docs/**`
- `tests/**`

**Deny:**
- Repo and agent files: `.github/**`, `.claude/**`, `knowledge/**`, `CLAUDE.md`, `docs/decisions.md`, `docs/adr/**`, `.env*`. CL-2: a `.claude` segment and `CLAUDE*.md` (such as `CLAUDE.local.md`) at **any depth**, because Claude Code loads nested ones. **`docs/06-security.md`** (D13.3, closes O6): the security doc that defines this policy.
- Netlify and server code: `netlify.toml`, `netlify/**`, `**/_headers`, `**/_redirects`, `public/sw.js`.
- Console and shared code: `console.html`, `console/**`, `src/console/**`, `shared/**`.
- PWA and `public/`: `public/**/*.{js,mjs,cjs}` (a script there is served from the root and could become a root-scope service worker), `src/pwa/**`, `offline/**`, `public/.well-known/**` (app-association files), and CL-3: `public/{auth,console,offline,account,pro}/**` (folders that would shadow those pages).
- Build and dependencies:
  - `vite.config.*` and every `*.config.{js,mjs,cjs,ts}`, `tsconfig*.json`;
  - `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`;
  - `scripts/**`;
  - `tests/secret-scan.mjs` (the secret scan the build relies on, T3).
- Database: `supabase/**`.
- Sign-in code: **`src/auth/**`** (decided by Argus, 06 §16) and everything the sign-in pages load (06 §19, T1): `auth/**`, `src/main.ts`, `src/i18n/*.ts`, `src/pages/_ui.ts`, `src/pages/shell.ts`, `src/pages/account.ts` (W2-3) and `src/pages/{login,signup,forgot,reset,callback,check-email,mfa,mfa-enroll}.ts`. JSON string catalogs (`src/i18n/*.json`) stay allowed: they are data shown with `textContent`. The console has its own strings in `src/console/strings/` (denied with the rest of `src/console/**`), so its import graph stays inside the deny list.

**The Supabase client setup lives in `src/auth/`** (the client factory with `flowType: 'pkce'`, storage and redirect URLs, plus the callback and reset logic). That is what gives the `src/auth/**` deny rule its meaning: an agent cannot switch the flow to implicit, change a `redirectTo`, or send a password somewhere new. Other `src/**` code imports the client from there and never calls `createClient` itself.

The read tools use a wider policy (`checkReadPath` in `paths.ts`): the write allow-list plus `supabase/migrations/**` and `.env.example`, never other `.env*` files, `node_modules`, `dist` or `.git`.

## 4. Calling Claude (Messages API)

- **SDK:** `@anthropic-ai/sdk` in TypeScript Netlify Functions.
- **Thinking:** adaptive thinking, and set `output_config.effort` per route. On Claude Opus 5.5 the default effort is `medium`, and thinking cannot be disabled.
- **Tools:** forced `tool_choice` (`any` / `tool`) returns a 400 on Opus 5.5 and Sonnet 5.5. Use `auto` plus `strict: true` tool schemas, and name the tool in the prompt.
- **Refusals:** handle `stop_reason: "refusal"`, and opt into server-side fallbacks (`betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`).
- **Streaming:** stream every response so long outputs don't time out. Use `finalMessage()` to get the full result.
- **Prompt caching:** cache each agent's system prompt (`cache_control: {type: "ephemeral"}`) to cut the cost of repeat turns.

### Chat (streaming, synchronous function, ≤ 60 s)

```ts
// netlify/functions/agent-chat.ts  (sketch)
import Anthropic from "@anthropic-ai/sdk";
import type { Config, Context } from "@netlify/functions";
import { consoleGuard } from "./_lib/console/runtime"; // kill switch → getUser → role → cookie → CSRF
import { take, spendCheck } from "./_lib/ratelimit";
import { getAgent } from "./_lib/agents";
import { http, toResponse } from "./_lib/http";
import { isBudgetError } from "./_lib/console/claude";
import { blockUntilNextMonth } from "./_lib/console/budget";

const client = new Anthropic(); // reads ANTHROPIC_API_KEY; holds no per-user state

export default async (req: Request, _ctx: Context) => {
  try {
    const caller = await consoleGuard(req, { csrf: true });           // throws 503/401/403
    if (!(await take("chat", caller.userId, 30, 3600))) throw http(429, "rate_limited");
    await spendCheck();             // monthly flag → 429 budget_reached; daily budget → 429 token_budget_exhausted
    const { agent: agentName, messages } = parseChat(await req.json()); // schema: roles, length, total size
    const agent = getAgent(agentName);                                // allow-listed; prompt + model id

    const stream = client.beta.messages.stream({
      model: agent.modelId,                     // e.g. "claude-opus-5-5"
      max_tokens: 4000,                         // chat cap (06 §12)
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },         // chat is latency-sensitive
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: [{ type: "text", text: agent.systemPrompt, cache_control: { type: "ephemeral" } }],
      messages,
    });

    const encoder = new TextEncoder();
    const body = new ReadableStream({
      async start(controller) {
        try {
          for await (const event of stream) {
            if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text: event.delta.text })}\n\n`));
            }
          }
          const final = await stream.finalMessage();
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ done: true, stop_reason: final.stop_reason })}\n\n`));
        } catch (err) {
          const budget = isBudgetError(err);                  // §3.4; no retry either way
          if (budget) await blockUntilNextMonth();            // flag in Blobs + one audit entry
          const error = budget ? "budget_reached" : "agent_error";
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error })}\n\n`)); // never leak details
        } finally {
          controller.close();
        }
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  } catch (err) {
    return toResponse(err);                     // { error: "<code>" } with the right status
  }
};

export const config: Config = {
  path: "/api/agent-chat",
  method: "POST",
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ["ip", "domain"] }, // Netlify rule 1
};
```

Note: the browser cannot set custom headers on `EventSource`, and EventSource only does GET. Use `fetch()` with a `ReadableStream` reader to consume this POST stream (it also carries the Bearer token and CSRF header).

### The `propose_change` tool (strict schema)

```json
{
  "name": "propose_change",
  "description": "Propose file changes for human review. Nothing is committed until a human approves. Only paths under src/, public/, styles/, docs/, tests/ and top-level *.html are accepted, and the server denies src/auth/, src/console/, public/sw.js, docs/decisions.md, docs/adr/ and other protected paths.",
  "strict": true,
  "input_schema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["summary", "files"],
    "properties": {
      "summary": { "type": "string", "description": "Commit message: one line, then why." },
      "files": {
        "type": "array",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["path", "action", "content"],
          "properties": {
            "path": { "type": "string" },
            "action": { "type": "string", "enum": ["create", "update", "delete"] },
            "content": { "type": "string", "description": "Full new file content; empty for delete." }
          }
        }
      }
    }
  }
}
```

The function **validates the input itself** (the path policy in §3.6, sizes, UTF-8, `stop_reason` not `max_tokens`) before it stores anything. It returns an `is_error: true` `tool_result` when validation fails, so the agent can correct itself. The tool description is a hint to the model; the server-side policy is the control.

## 5. Long agent jobs within Netlify's limits

| Limit | Value [N1][N2][N3] | Consequence |
|---|---|---|
| Synchronous / streaming function | **60 s**, 20 MB stream | Fine for chat turns at low effort. Too short for multi-step code work. |
| **Background function** | **15 min**, the caller immediately gets `202` | Run the multi-turn tool loop (read files, think, propose) here |

**Pattern: job + polling**

1. `POST /api/console/agent-job` (in the console router): runs the full gate (§3) and the Blobs job limit, creates `jobId`, writes `{status:"queued"}` to the `agent-jobs` Blobs store with `consistency: "strong"`, then `fetch`es the background function `agent-job-background` with the body `{ jobId }` and a **signed trigger** that only `console.ts` can mint, after its own full guard: headers `x-job-ts` (Unix seconds) and `x-job-sig` = hex HMAC-SHA256(`JOB_SIGNING_SECRET`, `` `${jobId}.${ts}` ``). Returns `202 { job_id }`. A resume (`resume_job_id`) creates a new job record with `status:"queued"` that loads the old job's checkpoint; it never re-queues the old record.
2. `agent-job-background.ts` (file name ends in `-background`), before any work:
   1. Recomputes the HMAC and compares in constant time (`timingSafeEqual`). A missing or wrong signature does nothing.
   2. Rejects a `ts` more than **60 s** old, or more than 5 s in the future.
   3. Reads the job from Blobs `agent-jobs` with `consistency: "strong"` and runs it **only if `status` is `queued`**.
   4. Flips it to `running` **once**, with a strongly consistent conditional write (`onlyIfMatch` with the ETag it just read). If the write loses the race, it stops.

   So a replayed or duplicated trigger never runs a job twice (docs/03 §4, function inventory). Then it:
   - Runs the manual tool loop: `read_file`, `list_files`, `propose_change`.
   - Streams each Claude call and uses `finalMessage()`; `max_tokens` 16,000 per call.
   - Uses a **task budget** (`output_config.task_budget`, beta `task-budgets-2026-03-13`) or a hard cap of N iterations, to finish well inside 15 min.
   - After each step it writes progress events to Blobs with `consistency: "strong"`, e.g. `{status:"running", events:[...], updatedAt}`.
   - It stops by about **13 min** of wall-clock time and saves a "continue" checkpoint (the message history) so the user can resume the job in a new run.
   - On a budget error (§3.4) it stops at once, saves the checkpoint and ends with `status:"error"`, code `budget_reached`. It never retries the step.
   - **Kill switch (§3.5, docs/06 Z1, K3, P10):** it reads the switch right after the claim and again **before every Claude call**, with the same reader as every console route (`runtime.ts` `killSwitchAllows`). When it is off, or the read fails, the job stops at once, saves the checkpoint, ends with `status:"error"`, code `disabled`, and writes a `kill_switch` audit entry (code `job_stopped`). The console shows "The job stopped because the console was turned off" (EN/ES) and offers Resume once the console is back on.
3. The client polls `GET /api/console/job/:id` every 2–3 s, or uses exponential backoff up to 10 s, and renders the events. When the job ends with `status:"proposal_ready"`, the diff view opens (`GET /api/console/proposal/:id`).
4. Background functions are fire-and-forget and give no automatic retry guarantee to the client. The job record is the source of truth: if `updatedAt` is older than 2 min while the status is `running` **or `queued`**, report `stalled` and offer a resume from the checkpoint. A `queued` job counts too because Netlify answers `202` to every background trigger: a run that fails before the claim (bad or late signature, bad body, a Blobs error, the function never starting) would otherwise stay `queued` for ever and count against the limit of 2 active jobs. Such a job can never start later (its trigger is refused after 60 s), so a resume cannot run the work twice. A resume of a job that has no checkpoint yet carries the original task over.
5. Polling counts against Netlify rule 2 (30 per 60 s). Polling every 3 s uses 20 of them; keep it at that pace or slower.

If jobs regularly need more than 15 min, move the agent loop to **Claude Managed Agents** (Anthropic hosts the loop and sandbox; sessions stream events). The Netlify function then only starts the session and relays events, and the approval and commit step stays in Netlify. That would be a new ADR.

## 6. Approve → commit → redeploy

`POST /api/console/approve/:id` runs the full gate (§3), the approvals counter (5 per day) and the deploy counter, re-checks the path policy, then commits.

**One file:** `PUT /repos/{owner}/{repo}/contents/{path}` with `message`, base64 `content`, `branch: "main"`, and the current blob `sha` (required for updates) [G3].

**Several files (recommended, one atomic commit)** with the Git Data API:

```
1. GET  /repos/{o}/{r}/git/ref/heads/main                       → headSha
2. Compare headSha with proposal.baseSha; for every changed path, check its current blob sha
   still matches → else 409 "stale_proposal"
3. GET  /repos/{o}/{r}/git/commits/{headSha}                    → baseTreeSha
4. POST /repos/{o}/{r}/git/trees  { base_tree: baseTreeSha,
       tree: [{ path, mode:"100644", type:"blob", content }...,   // create/update
              { path, mode:"100644", type:"blob", sha:null }...]} // delete
                                                                  → newTreeSha
5. POST /repos/{o}/{r}/git/commits { message, tree:newTreeSha, parents:[headSha] }   → newCommitSha
6. PATCH /repos/{o}/{r}/git/refs/heads/main { sha:newCommitSha, force:false }        → fast-forward only
```

- Send the headers `Authorization: Bearer $GITHUB_TOKEN`, `Accept: application/vnd.github+json` and `X-GitHub-Api-Version` (the docs currently show `2026-03-10`) [G3].
- The commit message ends with a trailer such as `Approved-via: CleanConnect Agent Console (proposal <id>, user <user id>)`.
- The push to `main` triggers **Netlify continuous deployment** automatically. A **build hook** POST [N4] is the fallback if auto-publishing is locked.
- The console shows the commit link. It can also show deploy status, which needs a Netlify API token; leave that for later to keep the number of secrets small.
- **Decided (D2 in [decisions.md](decisions.md)): Approve commits straight to `main`, with no PR step.** Do not turn on branch protection that requires PRs for `main`, or step 6 will fail. The Approve click is the only gate, so the `super_admin` gate, the path policy, the stale-base check, the QA/security review before approval, and the audit log are mandatory.
- **Deploy budget (Netlify Free, D3):** every commit to `main` that changes shipped files uses deploy credits (docs-only commits are skipped by the `ignore` rule, 03 §3). Batch changes into one proposal per feature. The console counts deploys this month, warns at 15 and blocks at 18 unless the human overrides; approvals are capped at 5 a day.
- **Rollback:** the console offers "Revert last agent commit", which creates a new commit restoring the parent's tree for those paths. It goes through the same approval flow. Netlify's instant rollback to an earlier deploy is the faster first step in an incident.

## 7. Build checklist

The build checklist moved to [07-build-plan.md](07-build-plan.md), **phase 4 (console gate)**, where each item has an owner and an exit test.

## Sources

- [C1] Claude Code — Subagents (file format): https://code.claude.com/docs/en/sub-agents
- Claude API — Messages API: https://platform.claude.com/docs/en/api/messages
- Claude API — Models overview: https://platform.claude.com/docs/en/about-claude/models/overview
- Claude API — Tool use: https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview
- Claude API — Streaming: https://platform.claude.com/docs/en/build-with-claude/streaming
- Claude API — Refusals and fallback: https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback
- [G1] GitHub — Managing personal access tokens (fine-grained): https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
- [G2] GitHub — Permissions required for fine-grained PATs: https://docs.github.com/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
- [G3] GitHub — Repository contents API: https://docs.github.com/rest/repos/contents
- GitHub — Git database (trees, commits, refs): https://docs.github.com/en/rest/git
- [N1] Netlify — Functions configuration: https://docs.netlify.com/build/functions/configuration/
- [N2] Netlify — Background functions: https://docs.netlify.com/build/functions/background-functions/
- [N3] Netlify — Functions API (streaming): https://docs.netlify.com/build/functions/api/
- [N4] Netlify — Build hooks: https://docs.netlify.com/build/configure-builds/build-hooks/
- Netlify — Blobs (consistency): https://docs.netlify.com/build/data-and-storage/netlify-blobs/
- Netlify — Environment variables: https://docs.netlify.com/build/environment-variables/overview/
- Netlify — Rate limiting: https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/
- [S1] (Not used since D14; kept for turning TOTP back on.) Supabase — MFA (`aal` and `amr` claims, server-side checks, unenroll downgrade): https://supabase.com/docs/guides/auth/auth-mfa (raw `.mdx` read 2026-12-08)
- [S2] (Not used since D14.) Supabase — TOTP MFA (enroll, challenge, verify): https://supabase.com/docs/guides/auth/auth-mfa/totp (raw `.mdx` read 2026-12-08)
- [A1] Claude API — Rate limits and spend limits (reaching a spend limit you set; tier cap): https://platform.claude.com/docs/en/api/rate-limits (read 2026-12-08)
- [A2] Claude API — Errors, error codes and SDK retries: https://platform.claude.com/docs/en/api/errors and https://platform.claude.com/docs/en/api/handle-errors (read 2026-12-08)
- OWASP — Cross-Site Request Forgery Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html
