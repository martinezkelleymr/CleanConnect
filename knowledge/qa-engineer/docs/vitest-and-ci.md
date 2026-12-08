# Vitest and CI gates

Sources:
- https://vitest.dev/guide/
- https://vitest.dev/guide/mocking
- https://github.com/GoogleChrome/lighthouse-ci/blob/main/docs/getting-started.md
- https://supabase.com/docs/guides/database/testing

- Vitest: `npm i -D vitest`; tests `*.test.ts`; `import { describe, it, expect, vi } from 'vitest'`; `vi.fn()`, `vi.spyOn`, `vi.stubGlobal('fetch', mockFetch)`, `vi.useFakeTimers()`. Runs TS natively (Vite transform). `vitest run --coverage`.
- Netlify Functions are plain `(Request, Context) => Response` functions: unit-test them by calling the default export with `new Request(...)` and a fake context (no server needed).
- Lighthouse CI: `lhci autorun` with assertions in `lighthouserc.json` (e.g. `categories:performance >= 0.9`, `categories:accessibility >= 0.95`, PWA installability audits).
- Database: pgTAP via `supabase test db` for every RLS policy.
- **Go/no-go rule (CleanConnect):** all suites green on iPhone/Pixel/Desktop projects, 0 axe violations, Lighthouse budgets met, no secrets in bundle, security sign-off for sensitive changes.
