---
name: release-and-incident
description: "Release, roll back and handle incidents for CleanConnect on Netlify + Supabase: release checklist, instant rollback, reversible migrations, secret rotation and user communication. Use before a release or when something breaks in production."
---

# Release and incident response

## Release checklist
1. QA gives a go (test-automation report). Security has signed off on sensitive changes.
2. Migrations are additive and already applied (or ship in the same change, with a tested down path).
3. Env vars are set for production. Feature flags default to off for risky features. **Restore point (D15, RG8):** do not set `GITHUB_TOKEN` in any Netlify context, or turn the payments flag on, until the lead has restored the console password (D15) and TOTP (D14) through new entries in `docs/decisions.md` and `CONSOLE_COOKIE_SECRET` was rotated after that deploy. Until then `netlify env:list` (names only) shows no `GITHUB_TOKEN`.
4. Check the Netlify credit budget (Free plan) before deploying.
5. After deploy: smoke test booking, sign-in, the pro checklist and the console login on a phone (no password form since D15: the page signs in to the console by itself).

## Incident
1. **Stabilize:** Netlify instant rollback to the last good deploy, and/or `CONSOLE_ENABLED=false`. Turn off the faulty feature flag.
2. **Assess:** what broke, who is affected, whether data or secrets are exposed. Sources: Supabase logs, Netlify function logs (Free keeps 1 day), the audit log.
3. **Contain:** rotate any exposed secret (Stripe, Anthropic, GitHub PAT, `CONSOLE_COOKIE_SECRET`). The Supabase publishable key is public by design and there is no secret key (D6). If an account or role is abused, demote the role by SQL in the dashboard and sign the user out everywhere (revoke sessions).
4. **Fix forward** through a normal proposal with a regression test.
5. **Communicate:** a short status note to affected users (EN/ES). Write a post-mortem in `docs/incidents/YYYY-MM-DD.md` (timeline, cause, fix, follow-ups).
