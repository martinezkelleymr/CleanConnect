# Holds (manual capture), refunds, disputes

Sources:
- https://docs.stripe.com/payments/place-a-hold-on-a-payment-method
- https://docs.stripe.com/refunds
- https://docs.stripe.com/connect/destination-charges#refund
- https://docs.stripe.com/disputes

- **Place a hold:** `capture_method: 'manual'`; after confirmation the PaymentIntent is `requires_capture`. Capture with `stripe.paymentIntents.capture(id, { amount_to_capture })` (≤ authorized; the remainder is released). Cancel with `paymentIntents.cancel(id)` to release.
- Online card authorizations are valid for **7 days** (some card types/MCCs differ; extended authorization up to 30 days is available for eligible users). CleanConnect books up to 14 days ahead, so: save the card with a SetupIntent (`setup_future_usage: 'off_session'`) at booking time, create the hold ~24 h before the job, capture after completion.
- **Refunds:** `stripe.refunds.create({ payment_intent, amount })`; with destination charges add `reverse_transfer: true` to pull the funds back from the pro, and `refund_application_fee: true` to return the platform fee. Refunds can't be larger than the captured amount.
- **Disputes:** on destination charges the dispute is debited from the platform balance (plus a dispute fee). Listen to `charge.dispute.created`, submit evidence (booking record, photos, messages) before the deadline; reverse the transfer from the pro if policy says so.
