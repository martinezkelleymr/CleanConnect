# Release test plan

> Owner: Tessa (qa-engineer). Written 2026-12-10 for wave 1 of the app build. Companion to [05 testing and accessibility](../05-testing-accessibility.md) (the per-area case lists P, G, E, A, T, W, B, S, X, RG) and [06 security §18](../06-security.md). This page says which suites run before a release, what each proves, the counts to expect, and when the answer is go or no-go.
> **No real Claude, GitHub, Stripe or Supabase call in any suite.** Never run `playwright install` (Chromium is preinstalled). Run E2E against a local build, never against a paid deploy preview (Netlify Free).

## 1. Suites

| # | Suite | Command | What it proves | Expected count (snapshot 2026-12-10) |
|---|---|---|---|---|
| 1 | **Unit** (Vitest, jsdom; mock self-tests use `@vitest-environment node`) | `npx vitest run` | Auth client, flows, next-guard, password rule, i18n catalog parity, booking format, the **secret scan itself** (93 cases), the GitHub and Anthropic mocks (20 + 13), the E2E fixture builders (9) | **459 tests** (grows with every wave; the total is a floor, a drop is a no-go) |
| 2 | **Type check** | `npx tsc --noEmit` | `src`, `netlify`, `tests` compile under `strict` | 0 errors |
| 3 | **RLS and RPC** (pgTAP) | `bash supabase/tests/run-local.sh` locally; `supabase db reset && supabase test db` with the CLI | Role matrix (anon, user, pro, host, super_admin) on every table and RPC; a user cannot change `profiles.role`; `price_cents` and `status` are not client-writable; catch-all over `pg_proc` and `pg_class` | **6 files, 222 tests** (last verified in 06 §18; re-run before release) |
| 4 | **Secret scan** | `npm run build` (scans `dist/`), then `node tests/secret-scan.mjs dist .` | No value shape anywhere in the repo or `dist/` (Supabase `sb_secret_`, `sbp_`; Anthropic `sk-ant-`; GitHub `github_pat_`, `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`; Stripe `sk_live_`, `sk_test_`, `rk_live_`, `rk_test_`, `whsec_`; PEM; JWT-like). `SUPABASE_SECRET_KEY` and `SUPABASE_SERVICE_ROLE_KEY` only inside `docs/**`, `.claude/**`, `knowledge/**`, `CLAUDE.md`, comments of `.env.example` (D6) | `secret-scan: clean` |
| 5 | **E2E and axe** (Playwright, three projects) | `npx playwright test` (config builds first) | See section 2 | **369 tests listed now** across 4 spec files (3 projects each: iPhone 15 and Pixel 7 phone layouts, Desktop Chrome); the fixtures self-check adds 13 x 3 = 39 of them |
| 6 | **Function integration** (Vitest, handler imported directly, mocks from `tests/mocks/`) | part of suite 1 once `netlify/functions/` lands | 401/403/409/429/503 matrix, stale proposal, idempotent approve, budget errors, Stripe signature. Not yet written: functions have not landed | 0 now; cases in 05 §3.2, §3.9, §3.12, §3.13 |
| 7 | **Lighthouse CI** (mobile profile) | on a preview or local `vite preview` | LCP < 2.5 s, CLS < 0.1, INP < 200 ms; JS <= 150 KB gzip first load | Not wired yet (needs a workflow; see section 5) |

## 2. What the E2E suite covers

| Area | Covered by | Notes |
|---|---|---|
| **Phone layouts** | Every spec runs on `iPhone 15` (Chromium with the iPhone descriptor: viewport, touch, DPR; **not Safari's engine**) and `Pixel 7` | Check 320 px reflow and 200% text in EN and ES (05 §3.3 E14) |
| **axe** | `pages.spec.ts` on each page in PAGES and on open dialogs, EN and ES; fail on serious or critical | Every new page or dialog must be added to `PAGES` in `tests/e2e/helpers.ts` |
| **Offline** | `pages.spec.ts` offline notices; PWA checks once `public/sw.js` lands (offline page with the network off, `/api/*` and `*.supabase.co` not in Cache Storage). The default config sets `serviceWorkers: 'block'`; PWA specs opt in per file | Gap until Piper's service worker exists |
| **Callback and open-redirect** | `callback.spec.ts`: `?next=` is ignored, `code` and `error` leave the address bar | |
| **Mocked Supabase session** | `tests/e2e/fixtures/` (`import { test, expect } from './fixtures'`): personas anon, customer, pro, host, `super_admin_aal1`, `super_admin_aal2`; `/auth/v1/*` and `/rest/v1/*` mocked at the page; any other Supabase host aborted; the session lives in `localStorage` under `sb-cctestref-auth-token` | The app must be built with `SUPABASE_URL=https://cctestref.supabase.co` and a fixture publishable key. The default test build blanks both, so signed-in flows need a second build (section 5) |
| **Console login and Approve against mocked GitHub** (to write with the console) | Start `tests/mocks/github-api.ts` (`start(port)`), run the function with `GITHUB_API_URL` set to its URL and `ANTHROPIC_BASE_URL` set to `tests/mocks/anthropic-sse.ts`. Flow: `super_admin_aal2` fixture, console password, chat streams a `propose_change`, diff shown as escaped text, Approve. Assert: **exactly one `POST /git/commits`, one `PATCH` with `force:false`, all paths and trees as proposed, the `Approved-via` trailer, zero calls to any other host** | Failure cases from the same mock: 422 non-fast-forward then one retry, 401 token expired, stale proposal, double approve is idempotent |

## 3. The mocks (all in `tests/mocks/`, self-tested in `tests/unit/`)

- `github-api.ts`: local Node HTTP server for the Git Data API (GET ref, GET commit, GET tree, GET contents, POST blobs, trees, commits, PATCH refs; `force:false` on a non-fast-forward is 422). `start(port) -> { url, calls, setHead, pushExternal, inject, commitsCreated, refUpdates, close }`. Records every call; never stores the token. Blob shas equal `git hash-object`, so the stale-base check can be tested with real values.
- `anthropic-sse.ts`: Messages API streaming. Builders: `text`, `proposeChange` (a `tool_use` streamed as `input_json_delta`), `refusal`, `maxTokensToolUse` (truncated JSON), `budget400`, `tierCap429`, `rateLimit429`, `overloaded529`, `midStreamError`. The Anthropic SDK is **not installed yet**, so the mock is verified against the documented event format with a plain `fetch` parser; re-verify against the SDK when Linus adds it.
- `tests/e2e/fixtures/`: `session.ts` builds tokens at run time only (a JWT-shaped token on disk would fail the scan, and a unit test proves that on purpose).

## 4. Go / no-go criteria

A release is **go** only when every line below holds. Any miss is **no-go**, with the gap named in the report.

1. Suite 1 passes with no skipped, `fixme` or `only` tests, and the count is not lower than the last go report.
2. `npx tsc --noEmit` is clean.
3. pgTAP passes (suite 3), including the catch-all tests; no new table without RLS, no new `security definer` function outside the reviewed exception list.
4. Secret scan is clean on the repo **and** on `dist/` after a fresh build (D6: no secret key, no service role, no value shape).
5. Playwright passes on iPhone, Pixel and Desktop with **zero serious or critical axe violations**, in EN and ES, with no retries needed (a test that passes only on retry is reported as flaky, and counts as a fail until fixed).
6. For any change to the console, functions, auth, payments or agents: Argus has signed off, and the Approve E2E against the mocked GitHub shows one atomic commit and no other outbound host.
7. Every user-facing string exists in EN and ES; Spanish sign-in, reset, TOTP and email strings carry Maria's approval (D10.7).
8. Lighthouse mobile budgets met (once wired).
9. Manual, once per release, recorded in the report: VoiceOver on iPhone, TalkBack on Android, install and offline on a real phone, and (before console go-live) the break-glass drill in 05 §3.15.
10. Deploy budget: the Netlify counter is under 15 of about 20 for the month (05 and 04 section 6); docs-only changes are skipped by the ignore rule and need no deploy.

**No-go regardless:** a High or Critical security finding open; a test weakened, skipped or deleted to get green; a bug fixed without a failing test first.

## 5. Known gaps and what unblocks them

| Gap | Needed from |
|---|---|
| Signed-in E2E needs a second Playwright web server built with the fixture `SUPABASE_URL` and key (a second `outDir` and port, or a project-level env), because the default build blanks Supabase | Piper or Nell (config), Tessa (specs) |
| No CI workflow exists: the scan, Vitest, pgTAP and Playwright do not run on push. The console PAT has no Workflows scope, so the lead must add `.github/workflows/test.yml` through Git | Lead, Nell |
| Netlify functions, the console and the service worker have not landed: suites 6 and the PWA and Approve specs are planned, not written | Linus, Piper |
| `ANTHROPIC_BASE_URL` and `GITHUB_API_URL` must be read only when a test flag is set, never in production, so a leaked env var cannot redirect the PAT | Linus; Argus to review |
| iPhone project runs Chromium, not WebKit (not installed). Safari-only behaviour is covered by the manual real-device check | Manual |
| pgTAP locally uses the plain Postgres harness, not `supabase test db` (no Docker) | Rowan, CI |
