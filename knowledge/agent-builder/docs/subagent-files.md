# Claude Code subagent files

Sources:
- https://code.claude.com/docs/en/sub-agents
- https://code.claude.com/docs/en/settings#tools-available-to-claude

- Project subagents live in `.claude/agents/<name>.md` (checked in); user ones in `~/.claude/agents/`. Project wins on name clashes. Manage interactively with `/agents`.
- File = YAML frontmatter + Markdown body (the body is the system prompt).
- Frontmatter fields:
  - `name` (required, lowercase-hyphen) and `description` (required): **when** to use the agent; Claude routes on it. "Use proactively…" encourages automatic delegation.
  - `tools`: allowlist (comma list); omit to inherit all tools. `disallowedTools`: denylist (CleanConnect experts: `Agent`).
  - `Agent(a, b)` in `tools` limits which subagents a main-thread agent (`claude --agent x`) may start.
  - `model`: `sonnet`, `opus`, `haiku`, a full model ID, or `inherit`. `effort`: `low`…`max`.
  - `skills`: list of skills whose **full content is preloaded** into the subagent at start (subagents don't inherit the parent's skills otherwise).
  - `color`, `memory` (`user`/`project`/`local` persistent memory dir), `isolation: worktree`, `permissionMode`, `mcpServers`, `hooks`, `maxTurns`, `background`.
  - Unknown fields (CleanConnect's `personality`) are ignored by Claude Code.
- Subagents can't see the parent conversation; the delegation prompt is their only input besides their system prompt and preloaded skills. CLAUDE.md is loaded for them as for the main session.
- Validate: `claude plugin validate <dir>` checks frontmatter syntax. Restart or use `/agents` to reload after editing files on disk.
- Write focused agents (one job), give minimal tools, describe the output format and the hand-off.
