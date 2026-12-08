# Claude Code skills

Sources:
- https://code.claude.com/docs/en/skills
- https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices
- https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview

- A skill is a folder `.claude/skills/<name>/` with a `SKILL.md` (YAML frontmatter + instructions) and optional supporting files (scripts, references, templates) loaded only when needed (progressive disclosure).
- Frontmatter: `name` (lowercase, hyphens, ≤ 64 chars; defaults to the folder name), `description` (what it does **and when to use it**, third person; Claude decides to load the skill from it), optional `allowed-tools`, `model`, `argument-hint`, `disable-model-invocation` (only the user can invoke it; such a skill **cannot be preloaded** by a subagent's `skills:`), `user-invocable: false` (hide from the `/` menu but let Claude use it).
- Users invoke a skill with `/<name> [args]`; `$ARGUMENTS` in the body receives them.
- Don't reuse names of bundled skills (e.g. `claude-api`); a project skill would shadow or conflict.
- Best practices (Agent Skills guide): keep SKILL.md concise (< 500 lines), assume Claude is smart (only add what it doesn't know), use concrete examples, give one default approach instead of many options, put long reference material in separate files linked from SKILL.md, test with real tasks.
- Prompting basics that apply to agent and skill bodies: be clear and direct, say why a rule exists, show the desired output format, use examples that match the desired behaviour.
