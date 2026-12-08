# Claude Code subagents: delegation, parallel runs, chaining

Sources:
- https://code.claude.com/docs/en/sub-agents
- https://code.claude.com/docs/en/common-workflows
- https://code.claude.com/docs/en/best-practices

- A subagent runs in its **own context window** with its own system prompt, tools and model, and returns only its final message to the caller. Use subagents to keep exploration and verbose output out of the main context.
- Claude delegates automatically based on each agent's `description`; you can also ask explicitly ("use the qa-engineer subagent…") or @-mention the agent.
- **Parallel:** start several subagents **in the same message** for independent work (e.g. schema + UI copy + threat model). Give each a disjoint set of files so their edits can't collide.
- **Chaining:** run dependent steps in order, passing the previous result into the next prompt (architect design → supabase migration → qa tests).
- Subagents **can't talk to each other**; the caller relays results. In CleanConnect the experts have `disallowedTools: Agent`, so every hand-off goes through the orchestrator.
- Running as the main agent with `claude --agent orchestrator`, the `tools: Agent(name, …)` allowlist restricts which subagents it can start. A subagent can spawn nested subagents up to three levels below the main conversation.
- A subagent starts **cold**: it doesn't see the conversation. Each delegation prompt must carry the goal, constraints, file paths, acceptance criteria and expected output format.
- Subagents can run in the background; results arrive when they finish. Don't predict their results.
- Best practices: give clear success criteria and a way to verify (tests, screenshots); keep tasks small; review results before passing them on.
