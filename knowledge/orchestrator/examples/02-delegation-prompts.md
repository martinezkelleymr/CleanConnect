# Worked example: self-contained delegation prompts (wave 2, sent in one message)

Subagents start cold, so each prompt carries everything it needs.

## To supabase-integration-expert
> Goal: add customer reviews of pros. Spec: docs/specs/reviews.md (read it first).
> Create `supabase/migrations/20261208120000_reviews.sql`: table `public.reviews` (id uuid pk, booking_id uuid unique references bookings, customer_id uuid default auth.uid(), pro_id uuid, rating int 1–5, body text ≤ 500 chars, created_at). Enable RLS. Policies: anyone authenticated can read reviews; only the booking's customer can insert, only when the booking status is `completed` and completed_at is within 14 days; no update/delete for users. Index pro_id. Use `(select auth.uid())`.
> Add pgTAP tests in `supabase/tests/database/reviews_test.sql` covering: customer inserts once, second insert fails, other user can't insert, anon can't read.
> Only touch those two files. Finish with the definition-of-done checklist and a hand-off report (what you need from whom).

## To ux-designer-apple-hig (Wren)
> Goal: design the "Rate your cleaning" flow. Spec: docs/specs/reviews.md.
> Deliver `docs/specs/reviews-flow.md` (entry points, sheet with medium detent, states: empty, error, offline, success; VoiceOver labels; WCAG 2.2 AA notes) and strings in `src/i18n/reviews.en.json` and `src/i18n/reviews.es.json` (same keys). Don't touch other files. End with a hand-off report for Sable (visual) and pwa-mobile-expert (build).

## Relaying a hand-off
When Wren reports "needs: star control visuals from Sable", the orchestrator starts Sable with Wren's spec path and the exact component name, not a summary from memory.
