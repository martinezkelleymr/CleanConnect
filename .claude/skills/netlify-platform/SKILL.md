---
name: netlify-platform
description: "Configure the Netlify platform for CleanConnect on the Free plan: netlify.toml, environment variables and scopes, Blobs, headers, deploy previews, build hooks, ignore builds, rollbacks and credit usage. Use for any build, deploy or hosting change."
---

# Netlify platform (Free plan)

## netlify.toml essentials
- `[build] command = "npm run build"`, `publish = "dist"`.
- **Ignore builds** when only files that never reach the site changed (saves credits). Exclusion form, so anything new builds by default; keep it identical to `netlify.toml`:
  `ignore = "git diff --quiet $CACHED_COMMIT_REF $COMMIT_REF -- . ':(exclude)docs' ':(exclude)knowledge' ':(exclude).claude' ':(exclude)CLAUDE.md' ':(exclude)README.md' ':(exclude).env.example' ':(exclude)tests' ':(exclude)supabase'"`
  The agent bundle (`_generated/agents.json`) is built from `knowledge/` and `.claude/agents/`, so a commit touching only those is skipped and the deployed bundle stays old until the next build.
- `[functions] directory = "netlify/functions"`, `node_bundler = "esbuild"`.
- Headers: a CSP that allows only `self`, `*.supabase.co`/`wss://*.supabase.co` and Stripe; `nosniff`; `Referrer-Policy`; `frame-ancestors 'none'`; `/console/*` → `X-Robots-Tag: noindex` and `Cache-Control: no-store`; `manifest.webmanifest` → `application/manifest+json`.

## Environment variables
- Set secrets in the Netlify UI or CLI, **never** in `netlify.toml` or the repo. Scope secrets to **Functions** only.
- Client-visible (functions read them too): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`. There is **no** Supabase secret-key variable (decision D6).
- Functions-only: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `STRIPE_RESTRICTED_KEY` (read-only), `STRIPE_DB_SECRET` (HMAC key for `apply_stripe_event`, also in Supabase Vault; not a Stripe secret; live values in the Production context only), `ANTHROPIC_API_KEY`, `GITHUB_TOKEN` (stays unset until the D15 restore point, RG8), `CONSOLE_COOKIE_SECRET`, `JOB_SIGNING_SECRET`, `CONSOLE_ENABLED`.

## Blobs
- `getStore({ name, consistency: "strong" })` for job status, rate limits, proposals, approvals and the audit log. Eventual consistency (up to 60 s to propagate) only for caches.

## Free-plan budget
- 300 credits a month, hard limit. The site **pauses** when they run out. About 20 production deploys.
- Each Approve in the Agent Console makes one production deploy, so batch changes. The console warns at 15 deploys and blocks at 18 deploys a month.
- Deploy previews (from branches/PRs) also cost credits; use them deliberately.

## Deploys and rollback
- Continuous deployment from `main`. Keep a build hook URL (a secret) as a fallback trigger.
- Rollback: in the Netlify UI, publish an earlier deploy (instant), then fix forward with a new commit.
