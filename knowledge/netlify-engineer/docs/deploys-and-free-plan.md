# Builds, deploys and the Free plan

Sources:
- https://docs.netlify.com/build/configure-builds/file-based-configuration/
- https://docs.netlify.com/build/configure-builds/ignore-builds/
- https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/
- https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/
- https://docs.netlify.com/build/configure-builds/build-hooks/

- `netlify.toml` at the base directory: `[build] command, publish, functions`, `[build.environment]` (non-secret), `[context.deploy-preview]`, `[[redirects]]`, `[[headers]]`, `[functions]`.
- **Ignore builds:** `[build] ignore = "git diff --quiet $CACHED_COMMIT_REF $COMMIT_REF -- src/ public/ netlify/ package.json"`. Exit code **0 = skip the build**, 1 = build. Saves credits when only docs/knowledge change.
- **Free plan (credit-based):** 300 credits/month. A production deploy costs 15 credits (≈ **20 deploys/month**); bandwidth, function invocations and compute also use credits. When credits run out the projects **pause** until the next cycle or an upgrade. Deploy previews don't cost deploy credits.
- **Instant rollback:** Deploys list → pick an earlier published deploy → "Publish deploy". Locked deploys stop auto-publishing.
- Build hooks: `POST https://api.netlify.com/build_hooks/<id>` triggers a build (keep the URL secret).
- CleanConnect: batch agent approvals, count production deploys in Blobs (warn at 15, block at 18), use the ignore command.
