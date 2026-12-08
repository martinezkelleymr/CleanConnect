# Claude tool use (for the console's propose_change tool)

Sources:
- https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview
- https://platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use
- https://platform.claude.com/docs/en/build-with-claude/structured-outputs

- Define tools in `tools: [{ name, description, input_schema, strict? }]`. A detailed `description` (what, when, limits) is the biggest factor in correct use.
- **`strict: true`** (top-level on the tool) guarantees the `tool_use.input` matches the schema; the schema needs `additionalProperties: false` and `required`.
- **Forced `tool_choice` (`any` / `tool`) returns 400 on Opus 5.5 and Sonnet 5.5.** Use `tool_choice: { type: "auto" }` and instruct the model in the system prompt to call `propose_change` when it wants to change files.
- Loop: when `stop_reason === "tool_use"`, run each `tool_use` block, append the assistant `content` unchanged, then one `user` message containing **all** `tool_result` blocks (`{ type: "tool_result", tool_use_id, content, is_error? }`). Parallel calls: return all results in a single message.
- Parse inputs as JSON objects (the SDK does); never string-match serialized input. Still **validate inputs server-side** (paths, sizes) because the model output is untrusted.
- When streaming with client tools, set `eager_input_streaming: true` on the tool and validate the parsed input (it may be truncated on `max_tokens`).
- CleanConnect: the console's only write tool is `propose_change`, which **does not write**: it stores a proposal that a human must Approve.
