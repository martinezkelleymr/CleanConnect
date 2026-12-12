# Worked example: STRIDE threat model for the Agent Console "Approve" endpoint

Feature: `POST /api/console/approve` commits a stored proposal to `main` with the fine-grained PAT (decision D2), which triggers a Netlify deploy.

| STRIDE | Threat | Control | Test |
|---|---|---|---|
| Spoofing | Attacker calls approve without logging in | Supabase session with `getUser()` (also catches revoked sessions) and `profiles.role = 'super_admin'` read fresh under RLS (D6/D7), **plus** the console password gate (D8; no TOTP or `aal2` since D14, whose accepted risk is that the sign-in password plus the console password is enough to approve): `__Host-` HMAC session cookie with payload `{ sid, sub, session_id, iat, last, exp }` that must match the token's user and session on every request, idle 30 min / absolute 8 h; scrypt-hashed password; 2 Netlify rate-limit rules (agent-chat, the console router) | `01-console-session.test.mjs` |
| Tampering | Proposal edited between review and approve; model writes `.claude/**`, workflows or `netlify.toml` | Proposal stored server-side (Blobs, strong consistency) with its hash; approve commits that exact hash; server-side path allow/deny-list | agent-console-engineer `02-path-policy.test.mjs` |
| Tampering | CSRF from another site | `SameSite=Strict`, Origin check, `Sec-Fetch-Site`, a session-bound `X-Console-CSRF` token, POST only | `checkCsrf` tests |
| Repudiation | "I didn't approve that" | Audit log entry (who/when/proposal hash/commit sha) in Blobs; commit message names the agent and proposal id | log assertion in function tests |
| Information disclosure | PAT or Anthropic key leaks to browser/logs | Keys only in Functions-scoped env vars; responses never echo env; log redaction; secret scan in CI. There is no Supabase secret key to leak (D6) | grep repo and bundle for `SUPABASE_SECRET_KEY`, `sb_secret_`, `github_pat_`, `sk-ant-` |
| Denial of service | Burning Netlify deploy credits (≈20 deploys/month on Free) or Anthropic spend | Deploy budget counter: warn at 15, block at 18; daily Anthropic spend cap; rate limits | unit test on budget counter |
| Elevation of privilege | Prompt injection makes the agent propose a malicious change | Human reviews the diff before Approve; no auto-approve; PAT has no Workflows/Admin scope; protected paths | manual review step + path tests |
| Elevation of privilege | A normal user (or a stolen non-admin session) calls approve; a user tries to set their own role | Role check on every request against `profiles.role`; users have no update grant on `role`, roles are granted by SQL only; no `user_metadata` authorization | function test: `user`/`pro`/`host` get 403; RLS test: role update denied |

Residual risk (D14): whoever holds a `super_admin`'s sign-in password (or Google account) is one factor, the console password, from approving; compensating controls are listed in D14 (at most 2 `super_admin`, weekly role check by the lead, 5 approvals a day, kill switch). Also: a reviewer approving a harmful but allowed change in `src/`. Mitigation: diff view highlights new external URLs and `fetch(` calls; QA go/no-go on risky changes. Sign-off: security-expert.
