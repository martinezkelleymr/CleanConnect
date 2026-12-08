---
name: test-automation
description: "Plan and write CleanConnect tests: Vitest unit tests, pgTAP RLS tests, function integration tests with mocked Claude/GitHub/Stripe, Playwright mobile E2E with axe, PWA checks, Lighthouse CI and secret scans. Use when adding tests or deciding go/no-go."
---

# Test automation

| Layer | Tool | Must cover |
|---|---|---|
| Unit | Vitest | Pricing and fees (in cents), the path validator (traversal, encoding, deny wins), cookie HMAC, rate-limit buckets, model-alias mapping |
| RLS | `supabase test db` + pgTAP | For each table: anon / owner / stranger / assigned pro × select / insert / update / delete |
| Functions | Vitest + direct handler import or `netlify dev` | 401/403/409/429 paths, forged prices rejected, webhook signatures, stale proposals, idempotent approve |
| External APIs | MSW / fetch stubs | Claude stream, `refusal`, `max_tokens`, 429/529; GitHub 409/422/401; Stripe events. **No real API calls in CI** |
| E2E | Playwright (`--trace off`), projects iPhone + Pixel + desktop | Book flow, host turnover, pro checklist offline, console login → approve (mocked GitHub) |
| A11y | `@axe-core/playwright` | Every page and dialog; fail on serious or critical |
| PWA | Playwright | Manifest fields and content type, service worker controls the page, offline page, `/api` and Supabase not cached, update flow |
| Performance | Lighthouse CI | LCP < 2.5 s, CLS < 0.1, INP < 200 ms (mobile) |
| Secrets | gitleaks + grep on `dist/` | No `sb_secret_`, `sk-ant-`, `github_pat_`, `ghp_`, `sk_live_`, `whsec_` |

- **CI fails if `SUPABASE_SECRET_KEY` or an `sb_secret_` value appears anywhere** in the repo or `dist/` (decision D6). Keep the `sb_secret_` pattern in the scan so a pasted key is caught. RLS tests seed as the database owner, never as `service_role`.
- Tests run in GitHub Actions on every push. The Agent Console shows the latest CI status of `main`.
- Netlify Free plan: run E2E against `netlify dev` or a local build in CI, not on paid deploy previews, unless needed.
- **Go/no-go report:** a list of the suites run, pass/fail, the new tests added, known gaps, and a release recommendation.
