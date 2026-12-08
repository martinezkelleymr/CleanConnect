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
- Webhooks (`/api/stripe-webhook`): verify the signature with `STRIPE_WEBHOOK_SECRET` using the **raw body**. Handle `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.dispute.created`, `account.updated`. Make handlers idempotent (store processed event IDs). The webhook carries no user token and there is no Supabase secret key (D6), so how it writes order state is an **open question for the lead**; do not add a `service_role` workaround.
- Card holds expire (about 7 days for most cards). For jobs booked further ahead, save the payment method and create the intent closer to the date.
- Disputes: attach check-in/out photos and the checklist as evidence.
- Never log card data. Use Stripe Elements / Payment Element (Stripe's PCI scope stays with Stripe).
- Subscriptions (Plus, Host plan, Pro Boost) use Stripe Billing on the platform account.
- Test mode keys in deploy previews, live keys only in production.
