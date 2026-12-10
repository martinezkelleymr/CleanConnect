# Builds, deploys and the Free plan

Sources:
- https://docs.netlify.com/build/configure-builds/file-based-configuration/
- https://docs.netlify.com/build/configure-builds/ignore-builds/
- https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/
- https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/
- https://docs.netlify.com/build/configure-builds/build-hooks/

- `netlify.toml` at the base directory: `[build] command, publish, functions`, `[build.environment]` (non-secret), `[context.deploy-preview]`, `[[redirects]]`, `[[headers]]`, `[functions]`.
- **Ignore builds:** `[build] ignore = "<command>"`. Exit code **0 = skip the build**, 1 = build. Saves credits when only files that never reach the site change. Use the **exclusion form** so anything new builds by default (an include list such as `-- src/ public/ netlify/ package.json` would silently skip a new top-level folder). CleanConnect's `netlify.toml` uses (kept identical to the file):
  `ignore = "git diff --quiet $CACHED_COMMIT_REF $COMMIT_REF -- . ':(exclude)docs' ':(exclude)knowledge' ':(exclude).claude' ':(exclude)CLAUDE.md' ':(exclude)README.md' ':(exclude).env.example' ':(exclude)tests' ':(exclude)supabase'"`
  `:(exclude)path` is a Git pathspec. Caution: `functions.included_files` ships `netlify/functions/_generated/**`, which `scripts/build-agents-json.mjs` builds from `knowledge/` and `.claude/agents/`. A commit that touches only those folders is skipped, so the deployed agent bundle stays old until the next build. Batch an agent or knowledge change with a code change, or trigger a build by hand when the console must see it.
- **Free plan (credit-based):** 300 credits/month. A production deploy costs 15 credits (≈ **20 deploys/month**); bandwidth, function invocations and compute also use credits. When credits run out the projects **pause** until the next cycle or an upgrade. Deploy previews don't cost deploy credits.
- **Instant rollback:** Deploys list → pick an earlier published deploy → "Publish deploy". Locked deploys stop auto-publishing.
- Build hooks: `POST https://api.netlify.com/build_hooks/<id>` triggers a build (keep the URL secret).
- CleanConnect: batch agent approvals, count production deploys in Blobs (warn at 15, block at 18), use the ignore command.
