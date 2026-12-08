---
name: agent-design
description: "Write and improve Claude Code subagents (.claude/agents/*.md) and skills (.claude/skills/*/SKILL.md) for the CleanConnect team. Use when adding, changing or reviewing an agent or a skill."
---

# Agent and skill design (Claude Code)

## Subagent files: `.claude/agents/<name>.md`
- Frontmatter between `---` lines, **first line of the file**. Required: `name` (lowercase-hyphen; no `:`; must not start with `-`) and `description` (when to delegate to it).
- Useful optional fields: `tools` / `disallowedTools`, `model` (`opus`, `sonnet`, `haiku`, `fable`, a full ID, or `inherit`), `skills` (preloaded; the **full skill content is injected at startup**; at most 32), `effort`, `maxTurns`, `color`, `memory`, `isolation: worktree`, `permissionMode`.
- Claude Code **ignores frontmatter fields it doesn't recognize** (a debug-log note only). `personality` is our own field, read by the Agent Console; also state the personality in the body so it actually shapes behavior.
- The body is the subagent's whole system prompt. It does **not** get the main Claude Code system prompt. It does load CLAUDE.md unless `omitClaudeMd: true`.
- Experts get `disallowedTools: Agent`, so they cannot spawn other agents. Hand-offs go through the orchestrator.
- Check the YAML with `claude plugin validate .claude/agents`.

## Skill files: `.claude/skills/<skill-name>/SKILL.md`
- The frontmatter `description` is the most important field: put the use case first (description + `when_to_use` are cut at 1,536 characters).
- **Never set `disable-model-invocation: true` on a skill that an agent preloads**; such skills cannot be preloaded.
- Keep the body short and imperative (under 500 lines). A preloaded skill costs tokens on every agent start. Put long reference material in supporting files in the skill folder and link to them.
- Avoid names of bundled skills (e.g. `claude-api`, `code-review`, `security-review`, `simplify`, `init`, `run`, `loop`).

## Roster discipline
- `docs/expert-roster.md` is the source of truth: when the skill matrix changes, update the agent's `skills:` list and the matrix together.
- Every skill has exactly one owner agent. Every agent preloads `definition-of-done`.
- Least privilege: grant only the tools the role needs. Reviewers can be read-only.

## Improving an agent
1. Collect evidence: the failing task, the transcript excerpt, and the expected behavior.
2. Make the smallest prompt or skill change that fixes it. Avoid shouting (all caps, "CRITICAL"); explain why instead.
3. Re-run the sample task. Record the change in the commit message.
4. Changes to `.claude/**` are made through normal Git, never through the Agent Console (it is on the console's deny list).
