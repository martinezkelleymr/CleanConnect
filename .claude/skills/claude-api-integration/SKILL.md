---
name: claude-api-integration
description: "Call the Claude API (Messages API) from CleanConnect's Netlify Functions with @anthropic-ai/sdk: models, streaming, adaptive thinking/effort, strict tools, refusals and fallbacks, prompt caching. Use for any code that talks to Claude."
---

# Claude API integration (from Netlify Functions only)

- SDK: `@anthropic-ai/sdk`. `new Anthropic()` reads `ANTHROPIC_API_KEY` from the environment. **Never call Claude from the browser.**
- Models (exact IDs, no date suffix): `claude-opus-5-5` (default), `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-2` (only if asked). Agent-file aliases map to them: `opus`/`inherit`/missing → `claude-opus-5-5`, `sonnet` → `claude-sonnet-5-5`, `haiku` → `claude-haiku-5-5`.
- Thinking: `thinking: { type: "adaptive" }`. On Opus 5.5 thinking cannot be disabled, and **effort defaults to `medium`**. Set `output_config: { effort: "low" | "medium" | "high" }` explicitly: `low` for chat, `high` for code proposals.
- Streaming: use `client.messages.stream(...)` (or `client.beta.messages.stream` with betas) for anything long, and `await stream.finalMessage()` for the full message. Keep chat turns well inside the 60 s function limit; run multi-step work in a background function.
- Tools: **forced `tool_choice` (`any`/`tool`) returns a 400 on Opus 5.5 and Sonnet 5.5.** Use `auto`, name the tool in the prompt, and set `strict: true` with `additionalProperties: false`. Validate tool input on the server anyway.
- Parallel tool calls: return **all** `tool_result` blocks in one user message, with `is_error: true` for failures.
- Stop reasons: check `stop_reason` before using content. On `refusal`, show a safe message. On `max_tokens` with a `tool_use`, don't run the tool.
- Refusal fallbacks (on by default): `betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`.
- No assistant prefill (400 on current models). Use structured outputs or instructions instead.
- Prompt caching: put the agent system prompt first with `cache_control: { type: "ephemeral" }`. Keep it byte-stable (no timestamps).
- Errors: catch the SDK's typed errors (`Anthropic.RateLimitError`, `Anthropic.APIError`…). Never forward raw error text to the browser.
- **Spend-limit errors (check these first, in one helper such as `isBudgetError`):** a limit we set (the $50 a month) returns **HTTP 400 `invalid_request_error`** whose message starts "You have reached your specified API usage limits" (no error code, so match status + type + that prefix, never the status alone); the tier cap returns **429 `rate_limit_error`** with `error.details.error_code: "enforced_spend_limit_reached"` and no `retry-after` (`Anthropic.EnforcedSpendLimitReachedError`). The 429 is a subclass of `RateLimitError`, so test for the budget case **before** the generic "busy, try again" branch. **Never retry a budget error**: end the stream or stop the job at a checkpoint, set the Blobs `anthropic_blocked_until` flag and audit once; later calls return `429 budget_reached` before calling Claude. Worked example and tests: `knowledge/agent-console-engineer/examples/01-chat-stream.mjs`; sources in `knowledge/agent-console-engineer/docs/claude-messages-api.md`.
- Cost guards: cap `max_tokens`, keep a daily token budget in Blobs, and keep the **$50 monthly spend limit** set in the Anthropic Console (D10.4). A task budget (`output_config.task_budget`, beta `task-budgets-2026-03-13`) is available for agent loops.

Reference: `docs/04-agent-console.md` §4. Official docs: https://platform.claude.com/docs
