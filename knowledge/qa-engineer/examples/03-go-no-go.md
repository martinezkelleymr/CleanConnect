# Worked example: QA go/no-go report

**Change:** Agent Console proposal #42, "Show booking list with cancel buttons" (src/pages/bookings.*)
**Commit candidate:** proposal hash `9f1c…`, files: 3 · **Deploy budget:** 11/18 used this month

| Gate | Result | Evidence |
|---|---|---|
| Unit (Vitest) | ✅ 48/48 | `vitest run` |
| RLS (pgTAP) | ✅ 22/22 | `supabase test db`; no policy changes in this proposal |
| E2E iPhone / Pixel / Desktop | ✅ 12/12 (4 tests × 3 projects) | `npx playwright test` |
| Accessibility | ✅ 0 axe violations; keyboard pass; VoiceOver labels "Cancel Deep clean" | axe test + manual |
| EN/ES strings | ✅ both present | Spanish project test |
| Lighthouse (mobile) | ✅ Perf 94, A11y 100 | `lhci autorun` |
| Secrets scan | ✅ none | bundle grep |
| Security sign-off | n/a (no auth/data/payments/functions change) | |

**Decision: GO.** Known gaps: WebKit engine not run in this container (Chromium with iPhone descriptor); covered in the weekly WebKit CI job.
