# Claude Messages API, models and streaming

Sources:
- https://platform.claude.com/docs/en/api/messages
- https://platform.claude.com/docs/en/about-claude/models/overview
- https://platform.claude.com/docs/en/build-with-claude/streaming
- https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking
- https://platform.claude.com/docs/en/build-with-claude/effort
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
- Depth/cost control: `output_config: { effort: "low"|"medium"|"high"|"xhigh"|"max" }`. **Opus 5.5 defaults to `medium`**: set it explicitly (CleanConnect console: `medium` for chat, `high` for code proposals).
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

## Prompt caching
- Prefix match over `tools` → `system` → `messages`. Put the stable agent prompt first with `cache_control: { type: "ephemeral" }`; never put timestamps or request IDs in it. Check `usage.cache_read_input_tokens`.
