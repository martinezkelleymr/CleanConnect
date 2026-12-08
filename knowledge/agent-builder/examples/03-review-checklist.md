# Worked example: agent-builder review of the two example files

| Check | i18n-reviewer agent | money-in-cents skill |
|---|---|---|
| `name` lowercase-hyphen, matches file/folder | ✅ | ✅ |
| `description` says what **and when** | ✅ "Use after any change to src/i18n/**" | ✅ "Use when writing or reviewing … prices" |
| Description quoted (contains `: `) | ✅ | ✅ |
| Least-privilege tools | ✅ read-only, `disallowedTools: Agent` | n/a |
| Model fits the job | ✅ `haiku` for a cheap, frequent review | n/a |
| Skills preloaded exist in `.claude/skills/` | ✅ `bilingual-content`, `definition-of-done` | n/a |
| No `disable-model-invocation` on a preloaded skill | n/a | ✅ |
| Not a bundled skill name | n/a | ✅ |
| Has "Before you answer" (knowledge folder) | ✅ | n/a |
| Output format + hand-off defined | ✅ | ✅ "Check before you finish" |
| Validated | ✅ `claude plugin validate examples/agents` | ✅ `claude plugin validate examples/skills` |
| Security review (changes to `.claude/**`) | required before moving into `.claude/agents/` | required before moving into `.claude/skills/` |
