# Webhooks and idempotency

Sources:
- https://docs.stripe.com/webhooks
- https://docs.stripe.com/webhooks#verify-official-libraries
- https://docs.stripe.com/api/idempotent_requests
- https://docs.stripe.com/connect/webhooks
- https://docs.stripe.com/events/manage-webhook-endpoints (undelivered events, List Events, 30 days)
- https://docs.stripe.com/keys/restricted-api-keys and https://docs.stripe.com/keys/permissions-reference (restricted keys, permission ids)
- https://docs.stripe.com/api/disputes/object (`payment_intent` is expandable)
- Read 2026-12-08 for ADR 0002 (`docs/adr/0002-stripe-webhook-verification.md` §8, sources S2 to S7); `docs.stripe.com` is blocked from the session shell, so the pages were read through the Firecrawl scraper. Items marked [A] there were not confirmed on a page.

- **Verify every webhook** with the endpoint's signing secret (`whsec_...`): `stripe.webhooks.constructEvent(rawBody, req.headers['stripe-signature'], secret)`. Use the **raw** request body (in a Netlify Function: `await req.text()`, never re-serialized JSON). Default tolerance 300 s protects against replay.
- The `Stripe-Signature` header is `t=<timestamp>,v1=<hex HMAC-SHA256 of "t.payload">`; Stripe may send several `v1` values during secret rotation.
- Return **2xx quickly**; do slow work afterwards (background function or `context.waitUntil`). Stripe retries failed deliveries for up to 3 days.
- Events can arrive **more than once and out of order**: store processed `event.id`s and make handlers idempotent; re-fetch the object if order matters. **Dedupe in the database, not in memory**: a function instance forgets everything on a cold start, and marking an event "seen" before it is applied loses it when the work then fails (Stripe's retry would be skipped as a duplicate). Insert the event id in a ledger table in the **same transaction** as the state change, and answer 2xx only after it commits.
- **CleanConnect's design is ADR 0002 (decision D9)**: a Netlify Function verifies the signature on the raw body (64 KB cap first, `constructEvent` with 300 s), checks an event-type allow-list, re-fetches the object with a read-only restricted key, then calls the narrow RPC `public.apply_stripe_event` as `anon` with typed fields and an HMAC under `STRIPE_DB_SECRET`. The RPC keeps the ledger. Worked, tested example: `knowledge/payments-engineer/examples/02-webhook.mjs`. A Supabase Edge Function and verifying in SQL are rejected (docs/adr/0002-stripe-webhook-verification.md).
- Connect: a separate endpoint (or `connect: true`) receives events from connected accounts (`event.account`), e.g. `account.updated`.
- **Idempotency keys** on every POST: `{ idempotencyKey }` option; same key + same params returns the first result for 24 h; reusing a key with different params is an error. Derive keys from your own IDs (`booking-<id>-capture`).
- Testing: `stripe.webhooks.generateTestHeaderString({ payload, secret })` builds a valid header offline; Stripe CLI `stripe listen --forward-to` and `stripe trigger` for local end-to-end.

## Connect scope: two endpoints (ADR 0002 §8.3, source: https://docs.stripe.com/connect/webhooks)
- With destination charges (also with `on_behalf_of`), payment, refund and dispute events use the **Your account** scope. `account.updated` for connected accounts uses the **Connected accounts** scope.
- The scope belongs to the **endpoint** ("Events from" in the Dashboard, or the `connect` parameter in the API), so CleanConnect needs **two endpoints, two routes and two secrets**: `/api/stripe-webhook` with `STRIPE_WEBHOOK_SECRET` (the four `payment_intent.*` types and `charge.dispute.created`) and `/api/stripe-webhook-connect` with `STRIPE_CONNECT_WEBHOOK_SECRET` (`account.updated`). One set for test mode, one for live. Each route accepts only its own types, so an event signed with the other endpoint's secret can never apply a type that belongs to this one.
- Stripe says production Connect endpoints can receive both live and test events, so the function checks `event.livemode` against its deploy context and ignores a mismatch (`200`, no database call). It reads the mode from the prefix of `STRIPE_RESTRICTED_KEY` (`rk_live_` or `rk_test_`) and refuses to start on any other prefix.
- A Stripe test endpoint needs a stable HTTPS URL, which a per-deploy preview URL is not [A in the ADR]. Accounts v1 (Express) is assumed; Accounts v2 would rename the events (`v2.core.account.*`) and needs a new ADR.

## Retries and resends (ADR 0002 §8.6, sources: https://docs.stripe.com/webhooks and https://docs.stripe.com/events/manage-webhook-endpoints)
- **Live mode:** Stripe retries an undelivered event for up to **3 days** with exponential back-off. **Sandbox:** 3 tries over a few hours, so a failing preview must be resent by hand. If an endpoint is disabled or deleted when a retry is due, further retries stop.
- **Manual resend:** the Dashboard "Resend" works for up to **15 days** after the event was created; the Stripe CLI (`stripe events resend <evt> --webhook-endpoint=<we_...>`) for up to **30 days**. A manual resend does not cancel the automatic retries.
- **Backlog after an outage:** List Events with `ending_before`, `types` and `delivery_success=false`; Stripe only returns events created in the last **30 days**, so 30 days is the hard recovery limit.
- Each delivery, retry or resend is signed with a fresh timestamp **[A]**, so the 300 s tolerance passes.
- **`constructEvent` refuses only OLD timestamps** (`timestampAge > tolerance` in stripe-node 23.2.0, `Webhooks.js`, `validateComputedSignature`); a header timestamp in the future gives a negative age and passes. Add your own check right after it: refuse when `|now - t| > 300 s`. Test it with `generateTestHeaderString({ ..., timestamp })` 301 s ahead.
- A request must be answered 2xx only after the work is committed. A failure that a retry could fix is 5xx (`503 retry_later` for "not ready yet" and transient errors); a recorded rejection that a retry could never change is `200` with an alert.

## Restricted key for the re-fetch (ADR 0002 §8.2, sources: https://docs.stripe.com/keys/restricted-api-keys and https://docs.stripe.com/keys/permissions-reference)
- The webhook code reads objects back from Stripe with a **read-only restricted key** (`STRIPE_RESTRICTED_KEY`), never `STRIPE_SECRET_KEY`. Permissions: **Read** on Payment Intents (`payment_intent_read`), Payment Disputes (`dispute_read`) and Accounts / connected accounts (`connected_account_read`). **Everything else, and every Write, is None.** `payment_intent_write` is what would allow capture and cancel, so it stays None. Check once in test mode that `POST /v1/payment_intents/{id}/cancel` with this key returns a permission error.
- In live mode Stripe only lets you create restricted keys, so the key that moves money is also an `rk_live_` key (with Write permissions); keep the two keys and their names separate.
- A dispute is read with `GET /v1/disputes/{id}?expand[]=payment_intent`: `Dispute.payment_intent` is expandable, so the PaymentIntent's `metadata.booking_id` arrives in the same call (https://docs.stripe.com/api/disputes/object).
- Card holds lapse by themselves after about 7 days (some card types differ); see `stripe-holds-refunds-disputes.md`.
