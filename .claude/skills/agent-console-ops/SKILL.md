---
name: agent-console-ops
description: "Operate the CleanConnect Agent Console safely: approvals straight to main, audit log, kill switch, the deploy-credit budget on Netlify Free, Anthropic spend, token expiry and reverting agent commits. Use when running, monitoring or changing console operations."
---

# Agent Console operations

- **Approve = commit to `main` = production deploy** (decisions D2 and D3). Before approving, confirm: the QA go report, security sign-off for sensitive paths, a diff the human can read, and the deploy counter below the limit.
- Deploy budget (Netlify Free, ~20 deploys a month): one proposal per feature; warn at 15; block at 18 unless the human overrides; docs-only and `.claude`-only changes are skipped by the `ignore` build command.
- Audit log (`audit` Blobs store): login ok/fail, chat, job start/end, proposal created, approve/reject, commit SHA, revert. Keep 12 months; never store secrets or full prompts with personal data.
- Kill switch: setting `CONSOLE_ENABLED=false` makes every console function return 503. Use it if anything looks wrong, then investigate through the audit log.
- Spend: set a monthly limit in the Anthropic Console; daily token budget in Blobs; per-request `max_tokens`.
- GitHub token: watch the expiry date; rotate before it expires or right away if it leaks (revoke → new token → env var → redeploy).
- Revert: "Revert last agent commit" builds a proposal that restores the parent's version of the changed paths, and goes through the normal Approve flow. For emergencies, use Netlify's instant rollback first.
- Weekly: review the audit log, deploy and credit usage, spend, failed jobs, and any `stale_proposal` or `refusal` trends.
