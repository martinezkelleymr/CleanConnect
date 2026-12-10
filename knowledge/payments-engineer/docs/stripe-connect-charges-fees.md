# Stripe Connect: accounts, destination charges, application fees

> **CleanConnect note (ADR 0003 §8, `docs/specs/booking-expiry.md`): this page's destination-charge example is Stripe reference, not our design.** The pro can change after the PaymentIntent exists, and an "any pro" booking has no pro at payment time, so CleanConnect uses **separate charges and transfers**: the PaymentIntent (`capture_method: manual`, `metadata.booking_id`, `transfer_group: booking-<id>`) carries **no `transfer_data`, no `on_behalf_of` and no `application_fee_amount`**; after capture, `transferToPro` creates a transfer with `source_transaction` to the pro who completed the job, for `pro_cents` (the platform keeps the booking fee and commission). The Stripe facts below stay correct; where they conflict with ADR 0003 §8, the ADR wins.

Sources:
- https://docs.stripe.com/connect
- https://docs.stripe.com/connect/charges
- https://docs.stripe.com/connect/destination-charges
- https://docs.stripe.com/connect/express-accounts
- https://docs.stripe.com/connect/account-links
- https://stripe.com/pricing

- **Account type:** Express connected accounts for pros (Stripe-hosted onboarding + Express Dashboard, platform controls payouts). Create with `stripe.accounts.create({ type: 'express', country: 'US', capabilities: { card_payments: { requested: true }, transfers: { requested: true } } })` (or the newer controller properties), then an **Account Link** (`type: 'account_onboarding'`, `refresh_url`, `return_url`); links expire, create a fresh one each time. Check `charges_enabled`/`payouts_enabled` (via `account.updated` webhook) before letting a pro accept jobs.
- **Charge type for a marketplace:** **destination charges**: the customer pays the platform, funds transfer to the pro's account:
  ```js
  stripe.paymentIntents.create({
    amount: 18725, currency: 'usd',
    application_fee_amount: 3500,            // platform keeps booking fee + commission
    transfer_data: { destination: 'acct_pro' },
    on_behalf_of: 'acct_pro',                // pro is merchant of record / settlement
    capture_method: 'manual',
  }, { idempotencyKey: `booking-${id}-pi` })
  ```
  With destination charges, the **platform pays Stripe fees** and is responsible for refunds and disputes. Alternatively use `transfer_data.amount` instead of `application_fee_amount`.
- **Separate charges and transfers** fit when one payment splits across several pros or the pro isn't known yet (`transfer_group`).
- **Pricing (US cards):** 2.9% + 30¢ per successful domestic card charge; Connect fees for accounts where the platform handles pricing (Express): ~$2 per monthly active account plus 0.25% + 25¢ per payout (check stripe.com/connect/pricing).
- Money is always in the **smallest currency unit (cents)** as integers.
