# Worked example: delegation plan for "Customers can review a pro after a completed booking"

## Plan
| # | Task | Owner | Files (exclusive) | Depends on | Done when |
|---|---|---|---|---|---|
| 1 | Requirements + rating rules (1–5, text ≤ 500 chars, one per booking, 14-day window) | product-strategist | docs/specs/reviews.md | — | Gherkin criteria written |
| 2 | Schema `reviews` + RLS + pgTAP | supabase-integration-expert | supabase/migrations/*_reviews.sql, supabase/tests/database/reviews_test.sql | 1 | pgTAP green |
| 3 | Review sheet flow + EN/ES copy | ux-designer-apple-hig | docs/specs/reviews-flow.md, src/i18n/reviews.*.json | 1 | flow spec + strings |
| 4 | Star control styling | ui-designer-apple-liquid-glass | src/styles/components/stars.css | 3 | contrast ≥ 4.5:1, 44 px targets |
| 5 | Build the sheet | pwa-mobile-expert | src/pages/review.*, src/components/star-rating.* | 2, 3, 4 | works offline-queued |
| 6 | Threat model (fake reviews, XSS in text) | security-expert | docs/security/reviews.md | 2 | sign-off |
| 7 | E2E + axe on iPhone/Pixel/Desktop | qa-engineer | tests/e2e/reviews.spec.ts | 5, 6 | go/no-go |

## Wave schedule
- **Wave 1 (one message, parallel):** task 1.
- **Wave 2 (parallel):** tasks 2 and 3; no shared files.
- **Wave 3 (parallel):** tasks 4 and 6.
- **Wave 4:** task 5. **Wave 5:** task 7 → report to user. One batched Approve = 1 deploy.
