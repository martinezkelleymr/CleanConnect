# Webhooks and idempotency

Sources:
- https://docs.stripe.com/webhooks
- https://docs.stripe.com/webhooks#verify-official-libraries
- https://docs.stripe.com/api/idempotent_requests
- https://docs.stripe.com/connect/webhooks

- **Verify every webhook** with the endpoint's signing secret (`whsec_...`): `stripe.webhooks.constructEvent(rawBody, req.headers['stripe-signature'], secret)`. Use the **raw** request body (in a Netlify Function: `await req.text()`, never re-serialized JSON). Default tolerance 300 s protects against replay.
- The `Stripe-Signature` header is `t=<timestamp>,v1=<hex HMAC-SHA256 of "t.payload">`; Stripe may send several `v1` values during secret rotation.
- Return **2xx quickly**; do slow work afterwards (background function or `context.waitUntil`). Stripe retries failed deliveries for up to 3 days.
- Events can arrive **more than once and out of order**: store processed `event.id`s and make handlers idempotent; re-fetch the object if order matters.
- Connect: a separate endpoint (or `connect: true`) receives events from connected accounts (`event.account`), e.g. `account.updated`.
- **Idempotency keys** on every POST: `{ idempotencyKey }` option; same key + same params returns the first result for 24 h; reusing a key with different params is an error. Derive keys from your own IDs (`booking-<id>-capture`).
- Testing: `stripe.webhooks.generateTestHeaderString({ payload, secret })` builds a valid header offline; Stripe CLI `stripe listen --forward-to` and `stripe trigger` for local end-to-end.
