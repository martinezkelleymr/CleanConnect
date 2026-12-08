# ADR D6: Use Stripe Connect destination charges with manual capture

- **Status:** Proposed (needs project lead approval; security-expert and payments-engineer reviewed)
- **Date:** 2026-12-08

## Context
Customers pay for a cleaning done by one independent pro. We earn a 7% booking fee plus a 13% commission (docs/01-business-model.md). Jobs are booked up to 14 days ahead and the final price can change (extra hours). We have no servers besides Netlify Functions (D1) and must keep money math in integer cents. Card authorizations last about 7 days.

## Options considered
1. **Destination charges + `application_fee_amount`**: one PaymentIntent per visit, funds go to the pro, platform keeps the fee. Platform pays Stripe fees and owns refunds/disputes.
2. **Separate charges and transfers**: flexible splits (several pros), more code and reconciliation.
3. **Direct charges on the pro's account**: pro is fully the merchant and pays fees; weaker platform control over refunds and the customer experience.

## Decision
We will use **destination charges** with `on_behalf_of` the pro, `capture_method: manual`, created about 24 h before the visit from a card saved with a SetupIntent at booking time, and captured after the job is marked complete. Webhooks go to one Netlify Function that verifies signatures and deduplicates by event id.

## Consequences
- ➕ One object per visit, simple reconciliation; Stripe fees are already in our unit economics (2.9% + 30¢).
- ➕ Holds within the 7-day window; customers aren't charged for cancelled jobs.
- ➖ Platform absorbs dispute losses and fees → need photo evidence and a claims reserve (1% GMV).
- ➖ Off-session hold can fail (expired card) → booking moves to "payment needed" and the customer is notified 24 h ahead.
- Team jobs (two pros) would need option 2 later: new ADR.
