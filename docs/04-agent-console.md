# 04 — Agent Console: Chat With the Agent Team and Approve Code Changes

> Research date: 2026-12-08. Sources are at the bottom. This is a **design**; no code exists yet.
> **Decided** ([decisions.md](decisions.md)): Approve commits straight to `main` (D2), Netlify Free plan (D3), fine-grained personal access token (D4).

## 1. What it does

A password-protected page at `/console` in the deployed app:

1. **Lists every agent** in `.claude/agents/*.md`, with its name, model and personality.
2. **Chat with any agent.** Claude is called **only from a Netlify Function**; the Anthropic API key is an environment variable and never reaches the browser.
3. **An agent can propose code changes** (a set of file edits). The user sees a diff and clicks **Approve** or **Reject**. Only on Approve does a function commit the change to GitHub `main`. Netlify's continuous deployment then rebuilds and redeploys the site.

```
Browser /console ──(HttpOnly session cookie)──> Netlify Functions
   ├─ POST /api/console/login            password → signed session cookie
   ├─ GET  /api/agents                   agents.json (generated at build time)
   ├─ POST /api/agent-chat               streams Claude's reply (≤ 60 s)
   ├─ POST /api/agent-job                starts a background job (≤ 15 min) → 202 + jobId
   ├─ GET  /api/jobs/:id                 polls job status/events from Netlify Blobs
   ├─ GET  /api/proposals/:id            proposal + diff
   └─ POST /api/proposals/:id/approve    commits to GitHub → Netlify redeploys
```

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

- At build time, `scripts/build-agents-json.mjs` parses the frontmatter. It writes a **public summary** (name, description, model, personality) to a JSON file that `/api/agents` serves, and it **bundles the full prompts into the functions only**. Use `included_files` in `netlify.toml`, or import a generated module.
- **Map Claude Code model aliases to API model IDs** on the server:

| Frontmatter `model` | API model ID |
|---|---|
| `opus` / `inherit` / missing | `claude-opus-5-5` |
| `sonnet` | `claude-sonnet-5-5` |
| `haiku` | `claude-haiku-5-5` |
| A full ID (e.g. `claude-fable-5-2`) | Used as-is, if it is on the server's allow-list |

## 3. Security design

| Control | Design |
|---|---|
| **Password gate** | `CONSOLE_PASSWORD_HASH` (scrypt hash with a salt; Node `crypto.scrypt`) is stored as a Netlify env var with the **Functions** scope. `/api/console/login` compares hashes with `crypto.timingSafeEqual`. On success it sets a cookie `cc_console=<payload>.<HMAC-SHA256>` with the flags **`HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=28800`** (8 h), signed with `CONSOLE_SESSION_SECRET`. Every console function verifies the cookie first. For a second factor, also require a Supabase session whose `profiles.roles` contains `admin`. |
| **CSRF** | `SameSite=Strict` cookie, plus a double-submit token header (`X-Console-CSRF`) on every POST, plus a check that the `Origin` header equals the site URL. |
| **No secrets in the browser** | The browser only ever receives agent summaries, streamed text, diffs and job status. `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, the Supabase secret key and the console secrets have the Functions scope only. Responses never echo env values. Logs redact the `Authorization` header and token patterns. |
| **GitHub token** | A **fine-grained personal access token**: **Only select repositories → this one repository**, **Contents: Read and write**, Metadata: Read (mandatory), **no Workflows permission**, expiration ≤ 90 days, renewed on a calendar reminder [G1][G2]. Without the Workflows permission, GitHub itself refuses changes to `.github/workflows/*`: updating workflow files needs Contents **and** Workflows write [G2]. |
| **Path allow-list** | Enforced on the server, **before saving a proposal and again before committing**. Normalize each path, reject `..`, absolute paths, backslashes, NUL bytes and symlinks. **Allow:** `src/**`, `public/**` (except `public/sw.js` — see the deny list), `*.html`, `styles/**`, `docs/**`, `supabase/migrations/**` (new files only), `tests/**`. **Deny (always wins):** `.github/**`, `netlify.toml`, `_headers`, `_redirects`, `netlify/functions/console-*`, `netlify/functions/agent-*`, `netlify/functions/proposal-*`, `scripts/build-agents-json.mjs`, `.claude/**` (agents cannot rewrite their own or other agents' prompts), `package.json`, lock files, `.env*`, `public/sw.js`. Limits: ≤ 20 files and ≤ 200 KB per proposal, UTF-8 text only. |
| **Human approval** | The model only *proposes*. Its tool writes a pending proposal to Blobs. It cannot commit. Approve is a separate POST that needs a valid session and CSRF token, and is idempotent (a proposal's status goes `pending` → `committed` exactly once, using strong consistency). |
| **Stale-base check** | A proposal records the `main` commit SHA it was based on and each file's blob SHA. On approval, if any target file changed on `main` since then, the approval is rejected with "regenerate against the latest code". This avoids silent overwrites. |
| **Rate limits** | The Netlify **Free plan allows 2 code-based `rateLimit` rules per project** (see [decisions.md](decisions.md), D3). Use them on `/api/console/login` and `/api/agent-chat`. Enforce every other limit with counters in **Netlify Blobs (strong consistency)**, keyed by IP and session. Suggested limits: login 5 per 15 min per IP (then a 15 min lockout); chat 30 per hour per session; background jobs 10 per day; approvals 20 per day. Also set a **monthly spend limit on the Anthropic Console**, cap `max_tokens`, and keep a daily token budget counter in Blobs. |
| **Prompt-injection hygiene** | Repo content and user text given to the agent are *data*. The agent has no tools beyond `read_file` (allow-listed paths only), `list_files` and `propose_change`. There is no shell and no network. The UI renders model output as escaped text or sanitized Markdown, never raw `innerHTML`. |
| **Kill switch and audit** | Set `CONSOLE_ENABLED=false` to turn off every console function. Each login, chat, job, proposal and approval is appended to an `audit` Blobs store (timestamp, IP hash, agent, files, commit SHA). |
| **Indexing and caching** | `/console/*` sends `X-Robots-Tag: noindex` and `Cache-Control: no-store`. The service worker never caches `/api/*`. |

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
import { requireConsoleSession, rateLimit } from "./_lib/console-auth";
import { getAgent } from "./_lib/agents";

const client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment

export default async (req: Request, _ctx: Context) => {
  await requireConsoleSession(req);           // throws a 401 Response if invalid
  await rateLimit(req, "chat", 30, 3600);
  const { agent: agentName, messages } = await req.json();
  const agent = getAgent(agentName);          // allow-listed; includes system prompt + model id

  const stream = client.beta.messages.stream({
    model: agent.modelId,                     // e.g. "claude-opus-5-5"
    max_tokens: 8000,                         // keep chat turns well inside 60 s
    thinking: { type: "adaptive" },
    output_config: { effort: "low" },         // chat is latency-sensitive
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: [{ type: "text", text: agent.systemPrompt, cache_control: { type: "ephemeral" } }],
    messages,                                 // validated: roles, length, total size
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
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: "agent_error" })}\n\n`)); // never leak details
      } finally {
        controller.close();
      }
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
};

export const config: Config = { path: "/api/agent-chat", method: "POST" };
```

Note: the browser cannot set custom headers on `EventSource`, and EventSource only does GET. Use `fetch()` with a `ReadableStream` reader to consume this POST stream.

### The `propose_change` tool (strict schema)

```json
{
  "name": "propose_change",
  "description": "Propose file changes for human review. Nothing is committed until a human approves. Only paths under src/, public/, docs/, tests/, supabase/migrations/ and top-level *.html are accepted.",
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

The function **validates the input itself** (allow-list, sizes, UTF-8, `stop_reason` not `max_tokens`) before it stores anything. It returns an `is_error: true` `tool_result` when validation fails, so the agent can correct itself.

## 5. Long agent jobs within Netlify's limits

| Limit | Value [N1][N2][N3] | Consequence |
|---|---|---|
| Synchronous / streaming function | **60 s**, 20 MB stream | Fine for chat turns at low effort. Too short for multi-step code work. |
| **Background function** | **15 min**, the caller immediately gets `202` | Run the multi-turn tool loop (read files, think, propose) here |

**Pattern: job + polling**

1. `POST /api/agent-job` (synchronous): checks the session and rate limits, creates `jobId`, writes `{status:"queued"}` to the `agent-jobs` Blobs store, then `fetch`es the background function `/api/agent-job-background` with the jobId and an **internal HMAC signature**, so that only the job starter can trigger it. Returns `{ jobId }`.
2. `agent-job-background.ts` (`config.background = true`):
   - Runs the manual tool loop: `read_file`, `list_files`, `propose_change`.
   - Streams each Claude call and uses `finalMessage()`.
   - Uses a **task budget** (`output_config.task_budget`, beta `task-budgets-2026-03-13`) or a hard cap of N iterations, to finish well inside 15 min.
   - After each step it writes progress events to Blobs with `consistency: "strong"`, e.g. `{status:"running", events:[...], updatedAt}`.
   - It stops by about **13 min** of wall-clock time and saves a "continue" checkpoint (the message history) so the user can resume the job in a new run.
3. The client polls `GET /api/jobs/:id` every 2–3 s, or uses exponential backoff, and renders the events. When the job ends with `status:"proposal_ready"`, the diff view opens.
4. Background functions are fire-and-forget and give no automatic retry guarantee to the client. The job record is the source of truth: if `updatedAt` is older than 2 min while the status is `running`, mark it `stalled`.

If jobs regularly need more than 15 min, move the agent loop to **Claude Managed Agents** (Anthropic hosts the loop and sandbox; sessions stream events). The Netlify function then only starts the session and relays events, and the approval and commit step stays in Netlify.

## 6. Approve → commit → redeploy

**One file:** `PUT /repos/{owner}/{repo}/contents/{path}` with `message`, base64 `content`, `branch: "main"`, and the current blob `sha` (required for updates) [G3].

**Several files (recommended, one atomic commit)** with the Git Data API:

```
1. GET  /repos/{o}/{r}/git/ref/heads/main                       → headSha
2. Compare headSha with proposal.baseSha; for every changed path, check its current blob sha
   still matches → else 409 "stale proposal"
3. GET  /repos/{o}/{r}/git/commits/{headSha}                    → baseTreeSha
4. POST /repos/{o}/{r}/git/trees  { base_tree: baseTreeSha,
       tree: [{ path, mode:"100644", type:"blob", content }...,   // create/update
              { path, mode:"100644", type:"blob", sha:null }...]} // delete
                                                                  → newTreeSha
5. POST /repos/{o}/{r}/git/commits { message, tree:newTreeSha, parents:[headSha] }   → newCommitSha
6. PATCH /repos/{o}/{r}/git/refs/heads/main { sha:newCommitSha, force:false }        → fast-forward only
```

- Send the headers `Authorization: Bearer $GITHUB_TOKEN`, `Accept: application/vnd.github+json` and `X-GitHub-Api-Version` (the docs currently show `2026-03-10`) [G3].
- The commit message ends with a trailer such as `Approved-via: CleanConnect Agent Console (proposal <id>)`.
- The push to `main` triggers **Netlify continuous deployment** automatically. A **build hook** POST [N4] is the fallback if auto-publishing is locked.
- The console shows the commit link. It can also show deploy status, which needs a Netlify API token; leave that for later to keep the number of secrets small.
- **Decided (D2 in [decisions.md](decisions.md)): Approve commits straight to `main`, with no PR step.** Do not turn on branch protection that requires PRs for `main`, or step 6 will fail. The Approve click is the only gate, so the allow-list, the stale-base check, the QA/security review before approval, and the audit log are mandatory.
- **Deploy budget (Netlify Free, D3):** every commit to `main` that changes the site uses deploy credits. Batch changes into one proposal per feature. The console counts deploys this month, warns at 15 and blocks at 18 unless the human overrides.
- **Rollback:** the console offers "Revert last agent commit", which creates a new commit restoring the parent's tree for those paths. It goes through the same approval flow.

## 7. Build checklist for the agent team

- [ ] `scripts/build-agents-json.mjs` + `personality` frontmatter on every agent
- [ ] `_lib/console-auth.ts` (scrypt verify, HMAC cookie, CSRF, origin check, kill switch)
- [ ] `_lib/ratelimit.ts` (Blobs, strong consistency) + `config.rateLimit` where supported
- [ ] `_lib/paths.ts` allow/deny validator + unit tests (traversal, encoding, deny precedence)
- [ ] `agent-chat.ts` (streaming), `agent-job.ts`, `agent-job-background.ts`, `job-status.ts`
- [ ] `proposal-approve.ts` (Git Data API, stale-base check, idempotency, audit log)
- [ ] `/console` UI: login, agent cards, chat pane, job progress, diff viewer (escaped), Approve/Reject
- [ ] Netlify env vars set (Functions scope); fine-grained PAT created; Anthropic spend limit set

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
- OWASP — Cross-Site Request Forgery Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html
