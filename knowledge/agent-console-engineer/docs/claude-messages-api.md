# Claude Messages API, models and streaming

Sources:
- https://platform.claude.com/docs/en/api/messages
- https://platform.claude.com/docs/en/about-claude/models/overview
- https://platform.claude.com/docs/en/build-with-claude/streaming
- https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking
- https://platform.claude.com/docs/en/build-with-claude/effort
- https://platform.claude.com/docs/en/api/rate-limits (spend limits; read 2026-12-08)
- https://platform.claude.com/docs/en/api/errors (error codes and retries; read 2026-12-08)
- https://github.com/anthropics/anthropic-sdk-typescript

## Endpoint and SDK
- Everything goes through `POST https://api.anthropic.com/v1/messages`. In Netlify Functions use the official SDK `@anthropic-ai/sdk`; `new Anthropic()` reads `ANTHROPIC_API_KEY` (set it as a Netlify env var, Functions scope, secret). Never call Claude from the browser.
- Request: `model`, `max_tokens`, `messages` (alternating `user`/`assistant`, first is `user`), optional `system`, `tools`, `thinking`, `output_config`.
- Response `content` is an array of blocks (`text`, `thinking`, `tool_use`...). Narrow on `block.type` before reading `.text`.
- `stop_reason`: `end_turn`, `max_tokens`, `stop_sequence`, `tool_use`, `pause_turn`, `refusal` (check `stop_details`). Always check it before using `content`.

## Models (Dec 2026)
| Model | ID | Context | $/MTok in / out |
|---|---|---|---|
| Claude Opus 5.5 (default) | `claude-opus-5-5` | 1M | 4 / 20 |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | 1M | 2 / 10 |
| Claude Haiku 5.5 | `claude-haiku-5-5` | 1M | 0.10 / 0.50 |
| Claude Fable 5.2 (most capable) | `claude-fable-5-2` | 1M | 8 / 40 |
- Use exact IDs, no date suffix. `client.models.list()` returns live `max_input_tokens`, `max_tokens`, `capabilities`.

## Thinking and effort
- Use adaptive thinking: `thinking: { type: "adaptive" }`. `budget_tokens` returns 400 on current models. On Opus 5.5 thinking can't be disabled (`{type:"disabled"}` → 400).
- Depth/cost control: `output_config: { effort: "low"|"medium"|"high"|"xhigh"|"max" }`. **Opus 5.5 defaults to `medium`**: set it explicitly. **CleanConnect console: `low` for chat** (latency-sensitive; the same value as the `claude-api-integration` skill and `docs/04-agent-console.md` §4, and as `examples/01-chat-stream.mjs`), **`high` for code proposals**. An older version of this note said `medium` for chat; that was wrong.
- Thinking text is omitted by default; set `display: "summarized"` to show a summary.
- **No assistant prefill** on current models (400). Use structured outputs or strict tools instead.

## Streaming (required for long output)
- Stream any request with large `max_tokens` to avoid HTTP timeouts. SDK: `const stream = client.messages.stream({...})`; `stream.on('text', (delta) => ...)`; `const msg = await stream.finalMessage()`. Don't wrap events in your own Promise.
- SSE event order: `message_start` → (`content_block_start` → `content_block_delta`* → `content_block_stop`)* → `message_delta` (final `stop_reason`, `usage`) → `message_stop`; `ping` and `error` events may appear.
- A Netlify streaming function returns `new Response(readableStream)` and has the same **60 s** limit (20 MB): long agent jobs must move to a background function (see long-running-jobs).

## Refusals and fallbacks
- On Opus 5.5 / Sonnet 5.5 / Fable, include server-side fallbacks: `client.beta.messages.create({ betas: ["server-side-fallback-2026-07-01"], fallbacks: "default", ... })`. A final `stop_reason: "refusal"` means the whole chain refused.

## Errors and retries
- SDK retries twice by default (`maxRetries`), timeout 10 min (TS units: ms). Catch typed errors most-specific first: `Anthropic.RateLimitError`, `Anthropic.AuthenticationError`, `Anthropic.BadRequestError`, `Anthropic.APIError`.
- The SDK follows an `x-should-retry` header when present; otherwise it retries connection errors, timeouts and 408, 409, 429 and 5xx, waiting for `retry-after` or backing off 0.5 to 8 s. It does not retry an error inside a stream. Source: https://platform.claude.com/docs/en/api/errors

## Spend limits: the two errors (read 2026-12-08)
Sources: https://platform.claude.com/docs/en/api/rate-limits ("Spend limits", "Reaching your spend cap", "Setting your own spend limit") and https://platform.claude.com/docs/en/api/errors (the 400 and 429 entries).

| Which limit | HTTP status | `error.type` | How to recognize it |
|---|---|---|---|
| A spend limit **we set** in the Claude Console (CleanConnect: **$50 a month**, lead decision 2026-12-08) | **400** | `invalid_request_error` | `error.message` starts with **"You have reached your specified API usage limits"** (a workspace limit: "...specified workspace API usage limits"); the message states when access resumes. **There is no error code**, so the start of the message is the only marker |
| The **tier's own monthly cap** (Start $500, Build $1,000, Scale $200,000; far above our $50) | **429** | `rate_limit_error` | `error.details.error_code` is **`enforced_spend_limit_reached`** (SDK class `Anthropic.EnforcedSpendLimitReachedError`, a subclass of `RateLimitError`). **No `retry-after` header**; access returns at 00:00 UTC on the 1st of next month |

Facts that shape the code:
- The 400 looks like any bad request, so match **status 400 + `invalid_request_error` + the message prefix**, never the status alone. The other 400s name a problem with the request.
- The 429 has the same `error.type` as a real rate limit. Tell them apart by `details.error_code`, not by the type. A real rate limit carries `retry-after` and may succeed on a retry; a spend-cap 429 never does until access resumes ("Retrying, including the SDK's automatic retries, fails until access resumes").
- Because `EnforcedSpendLimitReachedError` extends `RateLimitError`, a `catch (e) { if (e instanceof Anthropic.RateLimitError) ...busy... }` branch swallows it and tells the user to try again. Test for the budget case **first**.
- Limits on the Claude Code workspace are checked separately and can return a 429 with `retry-after`; we do not use that workspace for the console.
- The SDK also defines `ContractSpendLimitReachedError` (429, `contract_spend_limit_reached`) and `LinkedOrganizationSpendLimitReachedError` (402, `linked_organization_spend_limit_reached`) in `resources/shared`. They are not in the pages above; treat them as budget errors too.
- **Never retry a budget error** in our code. Stop the stream or the job, save the checkpoint, set the `anthropic_blocked_until` flag and audit once. Worked example: `isBudgetError` in `examples/01-chat-stream.mjs`, with tests built from the documented bodies.

## Prompt caching
- Prefix match over `tools` → `system` → `messages`. Put the stable agent prompt first with `cache_control: { type: "ephemeral" }`; never put timestamps or request IDs in it. Check `usage.cache_read_input_tokens`.
