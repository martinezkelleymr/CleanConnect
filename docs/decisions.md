# Decision Log

Decisions made by the project lead. Agents treat these as fixed. Changing one needs a new entry here, approved by the project lead.

| # | Date | Decision | Status |
|---|---|---|---|
| D1 | 2026-12-08 | CleanConnect is a **PWA on Netlify**: a static front end, plus **Netlify Functions** for the Claude and GitHub calls (and other server-side work such as pricing and payments). **No other servers.** Supabase (Free plan) is the database and auth: the browser uses only the project URL and publishable key, and RLS is on for every table. | Accepted |
| D2 | 2026-12-08 | **Approve commits straight to `main`.** In the Agent Console, clicking Approve makes one atomic commit to `main`, and Netlify's continuous deployment publishes it. There is no pull-request step, and `main` has no branch protection that requires PRs. | Accepted |
| D3 | 2026-12-08 | **Stay on the Netlify Free plan for now.** | Accepted |
| D4 | 2026-12-08 | **GitHub access uses a fine-grained personal access token**: this one repository only, **Contents: Read and write**, Metadata: Read, **no Workflows permission**, expiration ≤ 90 days. It is stored as `GITHUB_TOKEN`, a Netlify environment variable with the Functions scope. | Accepted |
| D5 | 2026-12-08 | The agent team is defined in [expert-roster.md](expert-roster.md). It is built as project subagents in `.claude/agents/` and project skills in `.claude/skills/`. The **orchestrator** runs experts in parallel, and experts hand work to each other **only through the orchestrator**. | Accepted |

## Consequences

### D2: Approve commits straight to `main`
- The human Approve click is the **only** review gate, so the console's safeguards are mandatory, not optional:
  - The server-side path allow/deny list, checked when a proposal is saved and again at commit.
  - The stale-base check: reject a commit if a target file changed on `main` since the proposal was made.
  - Idempotent approvals: a proposal can be committed only once.
  - The audit log and the `CONSOLE_ENABLED` kill switch.
- Before a proposal is shown for approval, the `qa-engineer` and `security-expert` agents must have reviewed it (see the Definition of Done in `.claude/skills/definition-of-done`).
- **Rollback** is a new "revert" commit made through the same Approve flow, or Netlify's instant rollback to an earlier deploy.

### D3: Netlify Free plan
- **Background functions are available on credit-based plans, including Free**, with the 15-minute limit [1]. Long agent jobs can run as designed.
- **Code-based rate-limit rules: 2 per project on Free** [2]. Use them for `/api/console/login` and `/api/agent-chat`. All other limits (job starts, approvals, the daily token budget) use counters in Netlify Blobs with strong consistency.
- **The Free plan is 300 credits a month, with a hard limit. When the credits run out, the site pauses** until the next cycle. Reports put this at roughly 20 production deploys, or ~15 GB of bandwidth [3][4]. Production deploys therefore cost real budget:
  - **Batch** agent changes, so one approval holds a whole feature, not one file.
  - Add a Netlify **`ignore` build command** that skips builds when only `docs/`, `.claude/` or `CLAUDE.md` changed:
    `ignore = "git diff --quiet $CACHED_COMMIT_REF $COMMIT_REF -- . ':(exclude)docs' ':(exclude).claude' ':(exclude)CLAUDE.md'"`
  - The console shows a **monthly deploy counter**, warns at 15 deploys, and blocks at 18 deploys unless the human overrides.
  - Watch credit usage in the Netlify UI. If the site is paused or close to the limit, upgrading is the human's decision.
- Observability keeps 1 day of history on Free [4]. The console's own audit log (in Blobs) is the durable record.

### D4: Fine-grained PAT
- Without the Workflows permission, GitHub itself rejects any change under `.github/workflows/` [5]. This is a second layer on top of the deny list.
- Renew the token before it expires. The console shows the expiry date (read from the `github-authentication-token-expiration` response header, when GitHub sends it) and warns 14 days ahead.
- If the token leaks: revoke it in GitHub settings, create a new one, update the Netlify env var, and check the audit log.

## Sources
1. Netlify — Background Functions (availability): https://docs.netlify.com/build/functions/background-functions/
2. Netlify — Rate limiting (rules per plan): https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/
3. Netlify — Credit-based pricing plans: https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/
4. Netlify Free plan limits, 2026 (third-party summaries): https://netli.fyi/blog/netlify-free-plan-limits-2026 and https://strictthemes.com/guides/netlify-pricing/
5. GitHub — Permissions required for fine-grained PATs: https://docs.github.com/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
