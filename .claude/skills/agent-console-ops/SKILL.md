---
name: agent-console-ops
description: "Operate the CleanConnect Agent Console safely: approvals straight to main, audit log, kill switch, the deploy-credit budget on Netlify Free, Anthropic spend, token expiry and reverting agent commits. Use when running, monitoring or changing console operations."
---

# Agent Console operations

- **Approve = commit to `main` = production deploy** (decisions D2 and D3). Before approving, confirm: the QA go report, security sign-off for sensitive paths, a diff the human can read, and the deploy counter below the limit.
- **Access:** every `super_admin` needs TOTP (`aal2`) in addition to the password (D10.3), then the console password (D8). A `super_admin` at `aal1` gets `403 mfa_required` and is sent to the TOTP step; with no enrolled factor they enroll first. Approvals are limited to **5 per day**.
- **Lost authenticator:** the lead runs the break-glass path in the Supabase SQL editor (docs/06 §16 item 4 (b)): **demote first**, remove the factors, delete the user's sessions, open enrollment, enroll two authenticators, re-grant with the factor-checked SQL, lock enrollment again. The app and the console have no path for this (no secret key, D6). The audit log cannot see a dashboard change, so write the reset down in the weekly review. Keep a second authenticator enrolled to avoid it.
- Deploy budget (Netlify Free, ~20 deploys a month): one proposal per feature; warn at 15; block at 18 unless the human overrides; docs-only and `.claude`-only changes are skipped by the `ignore` build command.
- Audit log (`audit` Blobs store): login ok/fail, chat, job start/end, proposal created, approve/reject, commit SHA, revert. Keep 12 months; never store secrets or full prompts with personal data.
- Kill switch: setting `CONSOLE_ENABLED=false` makes every console function return 503. Use it if anything looks wrong, then investigate through the audit log.
- **Spend: a $50 monthly hard limit** set by the lead in the Anthropic Console (D10.4), plus a daily token budget in Blobs and per-request `max_tokens`. Anthropic enforces the $50; our counters only make it less likely to be reached.
- **At the limit:** Anthropic answers HTTP 400 `invalid_request_error` ("You have reached your specified API usage limits") or, for the tier cap, 429 `enforced_spend_limit_reached`. The function detects it in one place, never retries it, ends chat with `budget_reached`, stops background jobs at a checkpoint (`status:"error"`, code `budget_reached`), sets the `anthropic_blocked_until` flag in Blobs `budgets` and audits once. Chat and job starts then return `429 budget_reached` until the first of next month (00:00 UTC). The console shows an EN/ES "Budget reached" notice and disables Send and Start job. **Approve, Reject and Revert keep working** (they call only GitHub). If the lead raises the limit early, clear the flag with the Netlify CLI. At Opus prices $50 can go in 3 to 13 busy days, so watch the "estimated spend this month" on the `session` action; the Anthropic Console is the source of truth.
- GitHub token: watch the expiry date; rotate before it expires or right away if it leaks (revoke → new token → env var → redeploy).
- Revert: "Revert last agent commit" builds a proposal that restores the parent's version of the changed paths, and goes through the normal Approve flow. For emergencies, use Netlify's instant rollback first.
- Weekly: review the audit log, deploy and credit usage, spend, failed jobs, and any `stale_proposal` or `refusal` trends.
