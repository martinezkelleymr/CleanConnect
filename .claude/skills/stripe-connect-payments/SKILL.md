---
name: stripe-connect-payments
description: "Implement CleanConnect marketplace payments with Stripe Connect from Netlify Functions: pro onboarding, PaymentIntents and holds, the 7% booking fee and 13% commission split, payouts, refunds, disputes and webhooks. Use for any money-moving code."
---

# Stripe Connect payments

- Pros: Connect **Express** accounts. Onboard with an Account Link. Store `stripe_account_id` (written by a function only).
- Money in cents. Fees come from `docs/01-business-model.md`: **booking fee 7% (min $5)** paid by the customer; **pro commission 13%** (10% for top-rated pros); Plus members pay a 3% booking fee.
- Flow:
  1. `/api/bookings-create` computes the price on the server and creates a PaymentIntent for job + booking fee, with `capture_method: "manual"` (a hold), `transfer_data.destination` = the pro's account, and `application_fee_amount` = booking fee + commission. Set an idempotency key per booking.
  2. On completion (photos uploaded, or 24 h with no dispute), capture the payment.
  3. Cancellation rules: free until 24 h before; after that, a partial charge as per the policy.
- **Webhooks (decided: D9, `docs/adr/0002-stripe-webhook-verification.md`; Penny owns the allow-list and transitions).** A Netlify Function verifies the signature, not the database and not a Supabase Edge Function (it would hold an RLS-bypassing key, against D6). Two Stripe endpoints, because Connect events have their own scope: `/api/stripe-webhook` (`STRIPE_WEBHOOK_SECRET`; `payment_intent.amount_capturable_updated`, `.succeeded`, `.payment_failed`, `.canceled`, `charge.dispute.created`) and `/api/stripe-webhook-connect` (`STRIPE_CONNECT_WEBHOOK_SECRET`; `account.updated`). Each route, in order:
  1. Raw body as bytes, capped at **64 KB** (`413`), then `stripe.webhooks.constructEvent(raw, sig, secret, 300)` plus our own refusal of a future timestamp (`|now − t| > 300 s`) → `400 invalid_signature`. Nothing is parsed or written before this.
  2. `event.livemode` must match the deploy context; a type not on this route's list is `200`, no database call.
  3. **Re-fetch** the object with the read-only **`STRIPE_RESTRICTED_KEY`** (Read on Payment Intents, Payment Disputes and Accounts only; never `STRIPE_SECRET_KEY`). The retrieved values, not the event body, go on. A dispute is fetched with `expand[]=payment_intent`.
  4. One call to `public.apply_stripe_event` as `anon` (publishable key; no secret key, D6): typed fields, a timestamp and an **HMAC-SHA256 under `STRIPE_DB_SECRET`** (Netlify Functions scope **and** Supabase Vault; not a Stripe secret). The RPC checks formats, a 60 s window, the HMAC, the allow-list, records the event id in `public.stripe_events` (**each event once, deduped in the database**), matches the stored PaymentIntent id, amount and currency, and applies only a forward transition. A well-formed non-`usd` currency is `rejected_mismatch`, not bad input.
  5. Answer **2xx only after the RPC commits**. `CS401`, `CS408`, `CS422` → `500`; `CS409` (not ready yet) and transient errors → `503 retry_later`; a recorded rejection or `needs_cancel` → `200` plus an alert. Stripe retries non-2xx for up to 3 days (live); a recorded rejection is replayed only after the lead deletes its ledger row and resends (Dashboard 15 days, CLI 30).
  Money in integer cents, at most 500000 (`MAX_PAYMENT_CENTS`). The webhook never calls a Stripe write. Worked, tested example: `knowledge/payments-engineer/examples/02-webhook.mjs`; notes: `knowledge/payments-engineer/docs/stripe-webhooks-idempotency.md`.
- Card holds expire (about 7 days for most cards). For jobs booked further ahead, save the payment method and create the intent closer to the date.
- Disputes: attach check-in/out photos and the checklist as evidence.
- Never log card data. Use Stripe Elements / Payment Element (Stripe's PCI scope stays with Stripe).
- Subscriptions (Plus, Host plan, Pro Boost) use Stripe Billing on the platform account.
- Test mode keys in deploy previews, live keys only in production.
