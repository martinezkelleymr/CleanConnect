# OWASP: LLM prompt injection and excessive agency

Sources:
- https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html
- https://genai.owasp.org/llmrisk/llm01-prompt-injection/
- https://genai.owasp.org/llmrisk/llm062025-excessive-agency/

- **LLM01 Prompt injection:** direct (user text) or indirect (content the model reads: repo files, web pages, issues) can redirect the model. There is no complete fix; design so injection has limited impact.
- Controls from the cheat sheet that CleanConnect applies:
  - constrain behaviour with a clear system prompt and **separate untrusted content** (delimit it and say it is data);
  - **validate and sanitize model output** before acting on it (path allow-list, size limits, schema validation with strict tools);
  - **least privilege** for tools and tokens (fine-grained PAT: one repo, Contents only);
  - **human-in-the-loop** for privileged actions (Approve before any commit);
  - render model output as text (no `innerHTML`), so output can't inject script (XSS);
  - monitor and log tool calls; rate-limit.
- **LLM06 Excessive agency:** limit functionality (only `propose_change`), permissions (no Workflows scope, protected paths like `.claude/**`, `netlify.toml`, console functions) and autonomy (no auto-merge; human approval).
