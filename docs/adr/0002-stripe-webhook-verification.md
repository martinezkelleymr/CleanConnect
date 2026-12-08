# ADR 0002: Verify the Stripe webhook in a Netlify Function; write through an HMAC-checked RPC

- **Status:** Accepted for the verification location (lead decision 4, 2026-12-08; decision **D9** in [decisions.md](../decisions.md)). The database-write design below is **proposed**: Argus signs it off, Rowan writes the SQL. Penny has settled the event allow-list, transitions, restricted-key permissions, Connect endpoint, `needs_cancel` path, amount cap and retry facts (§4 and §8, 2026-12-08); Argus and Tessa review them. Built in phase 5 ([07](../07-build-plan.md)).
- **Date:** 2026-12-08
- **Author:** software-architect (Lloyd)
- **Replaces:** open item O2 ("option B", Stripe signature checked in SQL), and the Stripe-webhook paragraph under "Costs" in [ADR 0001](0001-no-supabase-secret-key.md).

## Context

- Stripe calls `POST /api/stripe-webhook` with no user token. The handler must move money state (payment secured, captured, failed, disputed; pro account enabled).
- D1: a static site plus Netlify Functions, **no other servers**. D6: **no Supabase secret key and no `service_role` anywhere**. So the function can only reach Postgres as `anon` (publishable key, no Bearer token).
- Lead decision 4: verify Stripe's signature in a secure server-side function, **not a database function**; keep the webhook secret out of the front end; process the event and touch the database **only after** the signature is verified.
- A Supabase Edge Function is the other "server-side function" the lead named. Supabase gives every Edge Function these values by default: `SUPABASE_SECRET_KEYS`, the legacy `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_DB_URL` (a direct Postgres connection) [S1]. They bypass RLS and we cannot remove them.
- Stripe events can arrive more than once and out of order; in live mode Stripe retries undelivered events for up to 3 days with exponential back-off (sandbox: 3 tries over a few hours) [S2]. Details and the resend windows are in §8.6.

## Decision

```mermaid
sequenceDiagram
  participant S as Stripe
  participant F as stripe-webhook (Netlify Function)
  participant A as Stripe API (restricted read key)
  participant P as Postgres: apply_stripe_event (anon, security definer)
  S->>F: POST raw body + Stripe-Signature
  F->>F: body ≤ 64 KB (bytes from the stream) else 413
  F->>F: constructEvent(raw, sig, STRIPE_WEBHOOK_SECRET, 300 s) else 400
  F->>F: type on the allow-list? else 200 ignored (no DB work)
  F->>A: retrieve the object (PaymentIntent / Dispute / Account)
  A-->>F: current object (amount, currency, status, metadata.booking_id)
  F->>F: build canonical string, ts = now, sig = HMAC-SHA256(STRIPE_DB_SECRET)
  F->>P: rpc apply_stripe_event(typed fields, ts, sig)
  P->>P: formats → |now − ts| ≤ 60 s → HMAC (Vault) → allow-list → insert event id → lock booking → match → forward-only update
  P-->>F: outcome (committed) or named SQLSTATE
  F-->>S: 200 after commit; 5xx on transient or config errors (Stripe retries)
```

### 1. Signature verification runs in a Netlify Function

`netlify/functions/stripe-webhook.ts`, synchronous, `POST /api/stripe-webhook`, plus a second route `stripe-webhook-connect.ts` at `POST /api/stripe-webhook-connect` for Connect (connected-account) events. Both are thin wrappers over one module (`_lib/stripe-webhook-core.ts`) that differ only in the secret and the allow-list (§4, §8.3). In this order:

1. Method `POST` only.
2. Read the raw body as bytes, counting from the stream; over **64 KB** → `413 payload_too_large` (logged and alerted, 07 L-i). No HMAC, no parsing before this.
3. `stripe.webhooks.constructEvent(raw, header, STRIPE_WEBHOOK_SECRET, 300)`: raw body, the `Stripe-Signature` header, **300 s** tolerance. Any failure (missing header, bad signature, old timestamp) → `400 invalid_signature`. Nothing is parsed or written before this succeeds; `constructEvent` parses the JSON only after the HMAC matches.
   **`constructEvent` rejects only old timestamps, not future ones.** In stripe-node 23.2.0 (`validateComputedSignature` in `Webhooks.js`) the check is `timestampAge > tolerance` with `timestampAge = now − t`, so a `t` in the future gives a negative age and passes. The timestamp is inside the signed payload, so only a holder of the webhook secret could forge one, but a future-dated capture would stay replayable until its `t` ages out. So the function adds its own check right after `constructEvent` succeeds: read `t` from the header and refuse (`400 invalid_signature`) if `|now − t| > 300 s`. A Vitest case uses `generateTestHeaderString` with a `timestamp` 301 s ahead.
4. `event.livemode` must match the deploy context (live only in Production; the mode is read from the prefix of `STRIPE_RESTRICTED_KEY`, `rk_live_` or `rk_test_`). A mismatch → `200`, logged, no database call.
5. Event type not on **this route's** allow-list (§4) → `200 {received:true}`, no database call. Each Stripe endpoint is also subscribed to only its own types. So an event signed with the other endpoint's secret can never apply a type that belongs to this one.

`STRIPE_WEBHOOK_SECRET` (route `/api/stripe-webhook`) and `STRIPE_CONNECT_WEBHOOK_SECRET` (route `/api/stripe-webhook-connect`) live only in Netlify env vars, **Functions scope**, one value per endpoint and mode. They are never in Vault, the repo, the bundle or logs.

### 2. The function re-fetches the object from Stripe (decided: yes)

For every allow-listed event, the function retrieves the object with a **restricted, read-only Stripe key** (`STRIPE_RESTRICTED_KEY`: **Read** on Payment Intents, Payment Disputes and Accounts; every other resource and every Write is None; exact list in §8.2). It sends the RPC the **retrieved** values, not the event snapshot.

Why:
- **A leaked webhook secret is not enough.** A forged event, even with a valid signature, can only name an object id. What gets written comes from Stripe's API over TLS, authenticated by a different key.
- **Order stops mattering.** The RPC applies the object's current status, forward-only, so a late `amount_capturable_updated` after a capture is a harmless no-op.
- **Least privilege in code.** The handler that parses untrusted input holds a key that cannot capture, refund or pay out. Honest limit: Netlify scopes env vars by context, not by function, so `STRIPE_SECRET_KEY` is still present in the same environment. This limits what the webhook *code* can do, not what a full environment leak exposes.
- Cost: one Stripe GET per event (a dispute is fetched with `expand[]=payment_intent`, so its PaymentIntent's `metadata.booking_id` comes in the same call; `Dispute.payment_intent` is expandable [S7]), well inside the 60 s limit.
- **The retrieved status decides, not the event type.** The event only says which object to fetch; the transition is chosen from the fetched object (§4). A late or reordered event therefore cannot apply a stale state. No Netlify credit impact.

Retrieve outcomes: Stripe 5xx, timeout or 429 → `503 retry_later` (Stripe retries). Object not found → `200`, logged and alerted as `stripe_object_not_found` (a correctly signed event for a missing object means a config error or a leaked webhook secret; retrying cannot help).

### 3. The database write: `public.apply_stripe_event`, checked by HMAC

The same pattern as O7's `JOB_DB_SECRET`, made stricter.

```sql
public.apply_stripe_event(
  p_event_id    text,   -- evt_…
  p_type        text,   -- allow-listed event type
  p_object_id   text,   -- pi_… | dp_… | acct_…
  p_intent_id   text,   -- pi_… (null for account events)
  p_booking_id  uuid,   -- from the PaymentIntent's metadata.booking_id (null for account events)
  p_amount_cents int,   -- null for account events
  p_currency    text,   -- 'usd' (null for account events)
  p_status      text,   -- the retrieved object's status
  p_ts          bigint, -- Unix seconds, set by the function at call time
  p_sig         text    -- lowercase hex HMAC-SHA256 over the canonical string
) returns text          -- outcome
language plpgsql security definer set search_path = ''
-- revoke all on function … from public, anon, authenticated;
-- grant execute on function … to anon;      -- the webhook has no user token
```

**Canonical string** (built identically in TypeScript and SQL; nulls become empty strings):

```
cc-stripe-v1|<event_id>|<type>|<object_id>|<intent_id>|<booking_id>|<amount_cents>|<currency>|<status>|<ts>
```

Every field is format-checked first (`^evt_[A-Za-z0-9]{1,255}$`, `^(pi|dp|acct)_[A-Za-z0-9]{1,255}$`, a canonical lowercase UUID, `1 ≤ amount ≤ 500000` (§8.5), `^[a-z]{3}$` for currency, `^[a-z_]{1,40}$` for status), so no field can contain `|` and the string is unambiguous. One shared test vector is used by Vitest and pgTAP so the two builders cannot drift.

**Steps inside the RPC** (cheap checks first, so anonymous spam costs little):
1. Format and length checks on every argument → else `CS422`.
2. `abs(extract(epoch from now()) - p_ts) <= 60` → else `CS408`.
3. Read `stripe_db_secret` (and `stripe_db_secret_next`, if present, for rotation) from `vault.decrypted_secrets`. Recompute the HMAC with `extensions.hmac(…, 'sha256')`. Compare **in constant time in effect**: Postgres has no constant-time compare, so HMAC both the expected and the given value under a fresh random key (`extensions.gen_random_bytes(32)`) and compare those (06 §14). No match → `CS401`.
4. `p_type` on the allow-list → else `CS422` (defence in depth; the function filters first).
5. `insert into public.stripe_events (event_id, …) on conflict (event_id) do nothing`. No row inserted → return `duplicate`. **Each event id is applied once.**
6. Lock the target row `for update` (the booking by `p_booking_id`; for account events, the pro by `stripe_account_id`).
7. Match, or record a rejection: booking exists; its stored PaymentIntent id equals `p_intent_id`; `p_currency = 'usd'`; the amount rule for the retrieved status in §4. **Currency rule (settled): the format check only requires three lowercase letters; a well-formed non-`usd` currency is a mismatch, not bad input.** It is recorded as `rejected_mismatch` and answered `200` with an alert, because it is a real Stripe object that a retry can never change. `CS422` is only for malformed input.
   **Not ready yet:** if the booking exists but its stored PaymentIntent id is still null (`attach_payment` has not run: a sub-second race on an off-session hold), or a dispute arrives before its capture is applied, **raise `CS409`** (the whole transaction rolls back, the ledger row too). The function answers `503 retry_later` and Stripe retries. Recording these as a mismatch would lose the payment for good.
8. Apply only the allowed **forward** transition for `(object kind, p_status)` (§4.1). Not forward → outcome `stale`.
9. Update the ledger row's `outcome`, write the audit row (06 §13 item 8), return the outcome. The RPC call is one transaction: the ledger insert and the booking change commit together or not at all.

The RPC never takes money values from the call to *set* columns. Amounts are only compared with what `create_booking` stored.

**Ledger table** (Rowan; additive migration):

```sql
create table public.stripe_events (
  event_id   text primary key,
  type       text not null,
  object_id  text not null,
  booking_id uuid references public.bookings(id),
  outcome    text not null default 'pending'
             check (outcome in ('pending','applied','stale','rejected_not_found','rejected_mismatch','needs_cancel')),
  created_at timestamptz not null default now()
);
alter table public.stripe_events enable row level security;
revoke all on public.stripe_events from anon, authenticated;   -- no grants, no policies; only the RPC writes
```

About 200 bytes per event: negligible against the 500 MB Free database.

### 4. Allow-list and transitions (final; Penny, 2026-12-08)

**Six event types, on two endpoints** (§8.3). Anything else is answered `200` and ignored.

| Route (secret) | Event type | Object fetched |
|---|---|---|
| `/api/stripe-webhook` (`STRIPE_WEBHOOK_SECRET`) | `payment_intent.amount_capturable_updated` | PaymentIntent |
| | `payment_intent.succeeded` | PaymentIntent |
| | `payment_intent.payment_failed` | PaymentIntent |
| | `payment_intent.canceled` | PaymentIntent |
| | `charge.dispute.created` | Dispute, with `expand[]=payment_intent` |
| `/api/stripe-webhook-connect` (`STRIPE_CONNECT_WEBHOOK_SECRET`) | `account.updated` | Account |

**Not subscribed, on purpose:** `payment_intent.created`, `charge.*` other than the dispute (the PaymentIntent already carries the facts), `charge.dispute.updated` and `.closed` (v1: the lead answers disputes in the Dashboard; recording the outcome is a later addition), `charge.refunded` and `refund.*` (a refund is started by our own function with an idempotency key; a Dashboard refund is not mirrored in v1 [A]), `payout.*` (Express pros see payouts in their Stripe dashboard), and Stripe Billing events (Plus, Host plan and Pro Boost need their own addendum before any subscription state is trusted).

#### 4.1 Booking transitions (forward-only)

Two separate state machines. `bookings.status` is the job lifecycle and the webhook almost never touches it. `bookings.payment_status` is Stripe's truth, written only by this RPC (and read by `accept_job`, which must require `payment_status = 'secured'` instead of `payment_secured_at is not null`). Order: `unpaid` = `failed` (0) < `secured` (1) < `captured` (2); `cancelled` is final and reachable only from 0 or 1. `total_cents` means `price_cents + booking_fee_cents` (03 §2 has no such column yet; Rowan adds an expression or generated column).

The **retrieved status** picks the row. `p_amount_cents` means a different Stripe field per row, so the one signed number is always the one that is compared.

| Retrieved object | `p_amount_cents` is | Must match, else `rejected_mismatch` | Forward change | Not forward |
|---|---|---|---|---|
| PaymentIntent `requires_capture` | `amount_capturable` | `= total_cents` | `unpaid`/`failed` → `secured`; set `payment_secured_at` if null | `stale` |
| PaymentIntent `succeeded` | `amount_received` | `= capture_cents` (set earlier by the user-token RPC; null → mismatch), and `≤ total_cents` | 0 or 1 → `captured`; set `captured_cents`, `captured_at` (and `payment_secured_at` if null) | `stale` |
| PaymentIntent `requires_payment_method` (what `payment_failed` leaves) | `amount` | `= total_cents` | `unpaid` → `failed` | `stale` (a retry may already have secured it) |
| PaymentIntent `canceled` | `amount` | `= total_cents` | `unpaid`/`failed`/`secured` → `cancelled` | `stale` |
| Dispute, any status | dispute `amount` | `1 ≤ amount ≤ captured_cents`; the expanded PaymentIntent id equals the stored one | set `disputed_at` if null; **`status` `completed` → `disputed` only** | `stale` if `disputed_at` is set |
| Account (`account.updated`) | null | the pro with this `stripe_account_id` exists (else `rejected_not_found`) | set `pros.payout_status` to the word in 4.2 | `stale` if `p_ts` is older than `pros.stripe_synced_at` |

Rules that apply to every row:
- **A dispute never changes `status` unless it is `completed`.** A cancelled booking that gets a late-fee dispute must stay `cancelled`: moving it to `disputed` would take its slot back and break `bookings_one_live_booking_per_slot`, and the webhook would then fail forever.
- A dispute before its capture is applied raises `CS409` (§3 step 7), so Stripe retries. Events can arrive in any order [S2]; the status-based table makes that harmless.
- `secured` on a booking whose `status` is `expired` or `cancelled` sets `payment_status` (it is true) but **never changes `status`**. Outcome `needs_cancel`; the path is §8.4.
- `payment_status` `secured` → `cancelled` while the job is still `requested`, `accepted` or `in_progress` means a lost hold (for example it lapsed). Outcome `applied`, plus an alert `stripe_hold_lost`; `status` is not changed.
- A captured amount smaller than the authorised one is normal (a late-cancellation fee): the capture RPC stores the intended `capture_cents` first, and only that exact amount is accepted.

#### 4.2 Account status word

The function derives one word from the retrieved Account and sends it as `p_status`: `enabled` (`charges_enabled` and `payouts_enabled`), `restricted` (`details_submitted` but not both enabled), or `pending` (not `details_submitted`). `accept_job` requires the pro's `payout_status = 'enabled'`. Account state is a level, not a progression, so it can go back to `restricted`. Order is kept by `p_ts` (set after the Stripe GET returns) against `pros.stripe_synced_at`; a residual race of a few milliseconds between two simultaneous account events is accepted, and the next `account.updated` repairs it [A]. The function also checks `event.account` equals the object's `id` and refuses otherwise.

The webhook stays **read-only toward Stripe** (D9).

### 5. Results and error mapping

| Situation | RPC | Function answers | Stripe |
|---|---|---|---|
| Applied, stale, duplicate | returns outcome (committed) | `200 {received:true}` | done |
| Not found, mismatch, `needs_cancel` | records the outcome, returns it (committed) | `200`, logs and alerts the code | done; a retry could never match |
| Bad DB signature (`CS401`), stale call (`CS408`), bad input (`CS422`) | raises | `500 internal`, alert | retries for up to 3 days, enough to fix a secret mismatch or a mapping bug |
| Not ready yet (`CS409`: stored PaymentIntent id still null, or a dispute before its capture) | raises (ledger row rolled back) | `503 retry_later`, alert if it persists over 1 hour | retries |
| Transient: `40001`, `40P01`, `55P03`, `57014`, class `08`, `53`, network error | raises / fails | `503 retry_later` | retries |
| Signature fails in the function | not called | `400 invalid_signature` | retries, then gives up |

The function answers 2xx **only after the RPC has returned**, that is, after commit, except for ignored types and missing objects, which never touch the database. It logs the event id, type, outcome and a request id; never the body, the signature header, amounts with personal data, or any secret.

After a fix, a recorded rejection can be replayed only if the lead deletes its ledger row in the SQL editor and resends the event: from the Dashboard within **15 days** of the event, or with the Stripe CLI within **30 days** (§8.6).

### 6. Secrets

| Name | Where | Notes |
|---|---|---|
| `STRIPE_WEBHOOK_SECRET` | Netlify, Functions scope | The "Your account" endpoint (`/api/stripe-webhook`), one per mode. **Not** in Vault any more (option B is gone) |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | Netlify, Functions scope | The "Connected accounts" endpoint (`/api/stripe-webhook-connect`), one per mode. A name only; the lead creates the value in the Stripe Dashboard (§8.3) |
| `STRIPE_RESTRICTED_KEY` | Netlify, Functions scope | Read-only restricted key (§8.2); the live key in Production only, a test key elsewhere |
| `STRIPE_DB_SECRET` | Netlify, Functions scope, **and** Supabase Vault (`stripe_db_secret`) of the matching project | 32 random bytes as hex, made by the lead. **Not** a Stripe secret. Production and preview have different values, each matching its own Supabase project |

Rotation of `STRIPE_DB_SECRET`: add the new value to Vault as `stripe_db_secret_next` → set it in Netlify (functions pick it up on the next deploy: 1 deploy) → move it to `stripe_db_secret` and delete `_next`. During the overlap the RPC accepts either value.

### 7. What an attacker with only the anon (publishable) key can and cannot do

**Can:** see that `apply_stripe_event` exists and call it with any arguments; make Postgres run format checks and, with a fresh `ts`, one HMAC per call (a load cost, like spamming `quote_price`; arguments are length-capped before any hashing).

**Cannot:** produce a valid `p_sig` without `STRIPE_DB_SECRET`; replay a captured call after 60 s, or apply it twice within 60 s (the event id is already in the ledger); change any field of a signed call (the HMAC covers them all); read the ledger, Vault or bookings through this function (it returns only an outcome word); set any amount (amounts are only compared); move a booking backwards or revive an expired one.

**If `STRIPE_DB_SECRET` leaks** (for example, a full Netlify environment leak, which also leaks the Stripe keys): the attacker can mint fresh calls, but only ones that match a real booking's stored PaymentIntent id, `total_cents` and `usd`, and only forward. The worst case is marking an unpaid booking as secured, which the capture step later exposes. Response: rotate `STRIPE_DB_SECRET`, `STRIPE_WEBHOOK_SECRET` and the Stripe keys per the release-and-incident skill, and review the ledger.

### 8. Payments details (Penny)

Facts below were read on 2026-12-08 from the Stripe pages listed in Sources. `docs.stripe.com` is blocked from the session shell (proxy 403), so the pages were read through the Firecrawl scraper, and the `constructEvent` behaviour was read from the installed `stripe` package (23.2.0). Anything not confirmed there is marked **[A]**. Money is integer cents everywhere.

#### 8.1 Schema and RPC changes this adds (Rowan; all additive, no client grants)

- `bookings`: `payment_status text not null default 'unpaid' check (payment_status in ('unpaid','failed','secured','captured','cancelled'))`; `capture_cents int`, `captured_cents int`, `captured_at timestamptz`, `disputed_at timestamptz`. `total_cents` as `price_cents + booking_fee_cents`.
- `pros`: `payout_status text not null default 'pending' check (payout_status in ('pending','restricted','enabled'))`, `stripe_synced_at timestamptz`.
- User-token RPCs (not the webhook): `complete_job` and `cancel_booking` store `capture_cents` (the full total, or the cancellation-policy amount computed on the server) **before** the function calls Stripe capture; `release_hold` (§8.4).
- `apply_stripe_event` raises `CS409` (§3 step 7); `create_booking` refuses a total above the cap (§8.5).

#### 8.2 `STRIPE_RESTRICTED_KEY`: exact permissions

Create it in the Dashboard (API keys, custom permissions). In live mode Stripe only lets you create restricted keys, so the key that pays out (`STRIPE_SECRET_KEY`) will also be an `rk_live_` key with Write permissions [S5]; the two keys, and their names, stay separate.

| Dashboard resource | Setting | Permission id [S6] | Used for |
|---|---|---|---|
| Payment Intents | **Read** | `payment_intent_read` | `GET /v1/payment_intents/{id}` |
| Payment Disputes | **Read** | `dispute_read` | `GET /v1/disputes/{id}?expand[]=payment_intent` |
| Accounts (connected accounts) | **Read** | `connected_account_read` | `GET /v1/accounts/{id}` |
| Every other resource, every Write, and the "connected accounts" access setting | **None** | none | Including Charges and Refunds (not needed: the PaymentIntent has what we read and we do not expand `latest_charge`), Customers, Balance, Payouts, Transfers, Files, Application Fees, Events, Webhook Endpoints |

`payment_intent_write` is what would allow capture and cancel, so it must stay None. One manual check in test mode (Tessa): with this key, `POST /v1/payment_intents/{id}/cancel` returns a permission error. Adding any permission later needs Argus.

#### 8.3 Connect events need their own endpoint and secret (verified)

With destination charges (also with `on_behalf_of`) the payment, refund and dispute events use the **Your account** scope. `account.updated` for connected accounts uses the **Connected accounts** scope. The scope belongs to the endpoint (Dashboard "Events from", or the `connect` parameter in the API), so Stripe needs two endpoints [S3].

| | Endpoint A | Endpoint B |
|---|---|---|
| Events from | Your account | Connected accounts |
| Route | `/api/stripe-webhook` | `/api/stripe-webhook-connect` |
| Secret name | `STRIPE_WEBHOOK_SECRET` | `STRIPE_CONNECT_WEBHOOK_SECRET` |
| Subscribed types | the five payment and dispute types (§4) | `account.updated` |

The lead creates both in the Dashboard, once for test mode and once for live (four `whsec_` values, names only here). Stripe says production Connect endpoints can receive both live and test events [S3], hence the `livemode` check in §1. A Stripe test endpoint needs a stable HTTPS URL, which a per-deploy preview URL is not, so Nell picks one stable branch-deploy URL for test mode **[A]**. This integration uses Accounts v1 (Express). If we ever move to Accounts v2 the event names and scope change (`v2.core.account.*`), and that needs a new ADR [S3].

#### 8.4 Who cancels a `needs_cancel` hold

Never the webhook (D9) and never the browser (no Stripe key). The booking keeps `status` `expired` or `cancelled` and gets `payment_status = 'secured'`; the ledger says `needs_cancel`; an alert `stripe_hold_unreleased` fires.

1. **Prevention (partial).** When `create_booking` expires the caller's stale unpaid rows it returns their stored PaymentIntent ids, and `bookings-create` cancels each (`STRIPE_SECRET_KEY`, idempotency key `booking-<id>-release`). `bookings-cancel` does the same for a `requested` booking. A cancelled PaymentIntent cannot be paid late. Expiry is lazy, so this does not catch every case.
2. **The fix: the customer's own cancel path.** `bookings-cancel` also accepts the customer's own booking with `status in ('expired','cancelled')` and `payment_status = 'secured'`. It calls the narrow RPC `release_hold(booking_id)` with the user's token (checks `auth.uid()` is the customer, those two conditions, and `captured_cents is null`), then `paymentIntents.cancel(id, { idempotencyKey })`. The function does **not** write payment state: the `payment_intent.canceled` event moves `payment_status` to `cancelled` through the webhook. The return page triggers this automatically when it sees `expired` plus `secured` (Piper); EN/ES copy: "We released your card hold" (Wren).
3. **Mandatory check before any cancel:** retrieve the PaymentIntent and require `metadata.booking_id` equal to the booking. `attach_payment` stores a client-supplied id (03 §5.3), so without this check a customer could point their booking at someone else's PaymentIntent and make our write key cancel it. Argus to confirm.
4. **Backstop.** The alert reaches the lead, who can cancel in the Dashboard. Otherwise the hold lapses by itself: online card authorisations last about 7 days (some card types differ) [S8].
5. **Not in v1:** a daily `release-stale-holds` scheduled job. It has no user, so it needs its own HMAC-checked RPC and the lead's approval under O7.

#### 8.5 Maximum amount

`MAX_PAYMENT_CENTS = 500000` ($5,000) **[A]**. The largest guide price in 01 is about $650 (deep clean, larger home) and the average order is $175, so the cap is about 7 times the largest normal job. It is one number with three users:

- `create_booking` refuses a total above it with `amount_too_large` (422, "contact support@cleanconnect.com"; EN/ES copy by Wren). A booking is therefore never accepted and later rejected by the webhook.
- `apply_stripe_event` format check (`1 ≤ amount ≤ 500000`) and the function's own check before any HMAC.
- One SQL function `public.max_payment_cents()` returns it for both RPCs; a Vitest test asserts the TypeScript constant equals the SQL value. Raising the cap is one migration plus one deploy, never one side alone: an event above the cap is `CS422`, which Stripe would retry for 3 days. Partial captures and dispute amounts are below the cap by construction. Marco may change the number.

#### 8.6 Retries and resends (verified, [S2] [S4])

- **Live mode:** Stripe retries an undelivered event for up to **3 days** with exponential back-off. **Sandbox:** 3 tries over a few hours, so a failing preview must be resent by hand. If an endpoint is disabled or deleted when a retry is due, further retries stop.
- **Manual resend:** Dashboard "Resend" works for up to **15 days** after the event was created; the CLI (`stripe events resend <evt> --webhook-endpoint=<we_...>`) for up to **30 days**. A manual resend does not cancel the automatic retries.
- **Backlog after an outage:** List Events with `ending_before`, `types` and `delivery_success=false`; Stripe only returns events created in the last **30 days**. So 30 days is the hard recovery limit.
- **What it means here:** (1) any raise rolls back the ledger row, so a retry is processed again; `applied`, `stale` and `rejected_*` rows are final and a resend answers `duplicate` until the lead deletes the row (§5). (2) Each delivery, retry or resend is signed with a fresh timestamp, so the 300 s tolerance and the 60 s RPC window pass **[A]**; the RPC's `ts` is the call time in any case. (3) Because the table is status-based and re-fetches, a later event for the same object also repairs a missed one. (4) Persistent `5xx` or `503` for over 1 hour alerts the lead, well inside the 3 days.

## Consequences

**Good**
- No Supabase secret key and no other server (D1, D6 hold). The Stripe webhook secret never leaves Netlify.
- To write money state, an attacker needs `STRIPE_DB_SECRET` **and** must match stored values; a leaked webhook secret alone gets nothing past the re-fetch.
- Idempotent and atomic: the ledger insert and the state change share one transaction; Stripe gets 2xx only after commit.
- No extra deploys or credits; the ledger is tiny.

**Costs**
- `STRIPE_DB_SECRET` is a bearer-style secret kept in two places (Netlify and Vault); rotation takes three steps and one deploy.
- One more `anon`-executable `security definer` function. It joins the named exception list of the 06 §13 catch-all test (with `keepalive` and `quote_price`). It replaces the item 4 identity check (`auth.uid()`) with the HMAC check; Argus confirms that exception.
- One or two extra Stripe GETs per event, and a new restricted key to create and rotate.
- Two Stripe endpoints, two routes and two secrets per mode (§8.3), so four `whsec_` values to create and rotate.
- An `expired` or `cancelled` booking with a secured payment needs a cancel path outside the webhook (§8.4).
- A wrongly rejected event needs a manual ledger delete and resend.

## Alternatives considered

| Option | Why not |
|---|---|
| **Verify Stripe's signature in SQL** (old option B: raw body and header to the RPC, webhook secret in Vault, pgcrypto) | Rejected by the lead (decision 4: not a database function). It also put the Stripe secret in a second store and ran HMAC over 64 KB bodies in Postgres |
| **Supabase Edge Function** | Breaks D1 ("no other servers"). Its runtime is given `SUPABASE_SECRET_KEYS`, `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_DB_URL` by default [S1], so an RLS-bypassing credential would exist, against D6, even if our code never read it |
| **A Supabase secret key for the webhook only** (option D) | Rejected by D6 and Argus: the RLS-bypassing key returns on the most exposed endpoint |
| **Static shared secret, no timestamp or typed fields** (option A) | A leaked secret applies any event, forever. This ADR is option A hardened: 60 s window, HMAC over exact typed fields, each event once, and values matched against stored ones |
| **Trust the event payload, no re-fetch** | A leaked webhook secret would then be enough to forge state, and out-of-order events need extra logic. One GET per event is cheap |
| **Queue events in Blobs for a super_admin to apply** | Manual and slow; card holds lapse in about 7 days; does not scale |
| **Defer (option C)** | Keeps payments off. Still the fallback if Argus does not sign off; the design costs nothing until phase 5 |

## Verification (phase 5; Tessa)

- **Function (Vitest, Stripe mocked, headers from `generateTestHeaderString`):** body over 64 KB → 413 before any HMAC; missing, bad, 301 s-old **or 301 s-future** signature → 400 and no RPC call; a payment type sent to the Connect route (or `account.updated` to the payment route) → 200, no RPC call; `event.livemode` not matching the context → 200, no RPC call; a non-allow-listed type → 200, no RPC call; a dispute is fetched with `expand[]=payment_intent`; the Stripe key used for retrieval is `STRIPE_RESTRICTED_KEY`, never `STRIPE_SECRET_KEY`; RPC `CS409` → 503; the RPC receives the **retrieved** amount and status, not the event's; Stripe retrieve 5xx → 503; RPC `CS401` → 500; RPC `40001` → 503; 2xx only after the RPC resolves; logs contain no body, header or secret.
- **pgTAP:** `authenticated` cannot execute (`42501`); `anon` with a wrong signature → `CS401`; `ts` 61 s old or 61 s ahead → `CS408`; an altered field under the old signature → `CS401`; a bad format (a `|` in a field, a non-UUID booking id, an amount of 0 or 500001, a currency that is not three lowercase letters) → `CS422`; a non-allow-listed type → `CS422`; the same event id twice → `duplicate`, one change; wrong PaymentIntent id, wrong amount, or a well-formed non-`usd` currency (`eur`) → `rejected_mismatch`, booking unchanged; stored PaymentIntent id null → `CS409` and no ledger row; `succeeded` with `amount_received` different from `capture_cents` (or `capture_cents` null) → `rejected_mismatch`; a dispute before `captured` → `CS409`; a dispute on a `cancelled` booking → `disputed_at` set, `status` still `cancelled`; a backward move (`captured` then `requires_capture`) → `stale`; an older `account.updated` after a newer one → `stale`; a secured payment for an `expired` or `cancelled` booking → `needs_cancel`, not revived; `create_booking` and the RPC share one cap (`max_payment_cents()` equals the TypeScript constant); `stripe_db_secret_next` accepted during rotation; the shared test vector matches the TypeScript builder; the catch-all test lists `apply_stripe_event` as an allowed `anon` exception.
- **Manual, once, Stripe test mode on the preview project:** quote → book → hold → `payment_secured_at` set; the same event resent from the Dashboard → `duplicate`.

## Sources

- [S1] Supabase — Edge Functions secrets, "Default secrets": https://supabase.com/docs/guides/functions/secrets (raw `.mdx` read on 2026-12-08)
- [S2] Stripe — Webhooks (signature, 300 s tolerance, retries, ordering): https://docs.stripe.com/webhooks ; notes in `knowledge/payments-engineer/docs/stripe-webhooks-idempotency.md`
- Supabase — Vault (`vault.decrypted_secrets`): https://supabase.com/docs/guides/database/vault (raw `.mdx` read on 2026-12-08)
- [S3] Stripe — Connect webhooks (event scopes, separate endpoints, destination charges are "Your account"): https://docs.stripe.com/connect/webhooks
- [S4] Stripe — Manage webhook endpoints (process undelivered events, List Events, 30 days): https://docs.stripe.com/events/manage-webhook-endpoints
- [S5] Stripe — Restricted API keys (live mode allows only restricted keys): https://docs.stripe.com/keys/restricted-api-keys
- [S6] Stripe — API permissions reference (`payment_intent_read`, `dispute_read`, `connected_account_read`): https://docs.stripe.com/keys/permissions-reference
- [S7] Stripe — The Dispute object (`payment_intent` is expandable; status values): https://docs.stripe.com/api/disputes/object
- [S8] Stripe — Place a hold on a payment method (7-day authorisation): https://docs.stripe.com/payments/place-a-hold-on-a-payment-method ; notes in `knowledge/payments-engineer/docs/stripe-holds-refunds-disputes.md` (not re-read this round)
- `stripe-node` 23.2.0, `Webhooks.js`, `validateComputedSignature`: rejects only `timestampAge > tolerance` (checked in `knowledge/node_modules/stripe`)
