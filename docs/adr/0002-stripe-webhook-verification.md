# ADR 0002: Verify the Stripe webhook in a Netlify Function; write through an HMAC-checked RPC

- **Status:** Accepted for the verification location (lead decision 4, 2026-12-08; decision **D9** in [decisions.md](../decisions.md)). The database-write design below is **signed off** by Argus (06 §14.1, round 3; conditions met); Rowan writes the SQL in phase 5. Penny has settled the event allow-list, transitions, restricted-key permissions, Connect endpoint, `needs_cancel` path, amount cap and retry facts (§4 and §8, 2026-12-08); Argus and Tessa review them. **Argus signed the design off with conditions (06 §14.1, 2026-12-08); Penny's changes for S9, S2, S3, S4, S5 and S8 are in §1, §3, §6, §8.4, §8.5, §8.7 and §8.8 (2026-12-08).** Built in phase 5 ([07](../07-build-plan.md)).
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
2. Read the raw body as bytes, counting from the stream; over **64 KB** → `413 payload_too_large`, **with an alert** (`payload_too_large`, §8.8; 07 L-i). No HMAC, no parsing before this. A real Stripe event over 64 KB would get `413` on every retry and be lost, so the alert is how we would notice; the answer then is to raise the cap for that route, or to switch that endpoint to Stripe's thin events. The re-fetch means the body is only needed for the event id and type (S5).
3. `stripe.webhooks.constructEvent(raw, header, STRIPE_WEBHOOK_SECRET, 300)`: raw body, the `Stripe-Signature` header, **300 s** tolerance. Any failure (missing header, bad signature, old timestamp) → `400 invalid_signature`. Nothing is parsed or written before this succeeds; `constructEvent` parses the JSON only after the HMAC matches.
   **`constructEvent` rejects only old timestamps, not future ones.** In stripe-node 23.2.0 (`validateComputedSignature` in `Webhooks.js`) the check is `timestampAge > tolerance` with `timestampAge = now − t`, so a `t` in the future gives a negative age and passes. The timestamp is inside the signed payload, so only a holder of the webhook secret could forge one, but a future-dated capture would stay replayable until its `t` ages out. So the function adds its own check right after `constructEvent` succeeds: read `t` from the header and refuse (`400 invalid_signature`) if `|now − t| > 300 s`. A Vitest case uses `generateTestHeaderString` with a `timestamp` 301 s ahead.
4. `event.livemode` must match the deploy context. **The mode comes from one function, `stripeMode()`, which fails closed** (S3, §6.1): it reads the prefix of `STRIPE_RESTRICTED_KEY` (`rk_live_` → live, `rk_test_` → test); **any other prefix, an empty or missing value, or a live key outside the Production context throws**. A throw is `500 misconfigured` on every request, with the alert `stripe_config_invalid`. It runs **after** the signature check (steps 1–3), so only a validly signed Stripe request can raise the alert, and before any Stripe re-fetch or RPC call. A valid but different `event.livemode` → `200`, logged, no database call.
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

Every field is format-checked first (`^evt_[A-Za-z0-9]{1,255}$`, `^(pi|dp|acct)_[A-Za-z0-9]{1,255}$`, a canonical lowercase UUID, `1 ≤ amount ≤ 500000` (§8.5), `^[a-z]{3}$` for currency, `^[a-z_]{1,40}$` for status), so no field can contain `|` and the string is unambiguous.

**The HMAC key encoding (S4, decided).** `STRIPE_DB_SECRET` is **32 random bytes written as 64 lowercase hex characters**, the same text in Netlify and in Vault (`stripe_db_secret`, and `stripe_db_secret_next` during rotation). **The HMAC key is the 32 decoded bytes, not the hex text.** Both sides decode before use:

| Side | Key | Message |
|---|---|---|
| TypeScript | `Buffer.from(secretHex, 'hex')`, after `/^[0-9a-f]{64}$/.test(secretHex)` | `createHmac('sha256', key).update(canonical, 'utf8').digest('hex')` |
| SQL | `decode(v_secret, 'hex')`, after `v_secret ~ '^[0-9a-f]{64}$'` | `encode(extensions.hmac(convert_to(v_canonical, 'UTF8'), v_key, 'sha256'), 'hex')` |

The format check is not optional: `Buffer.from('zz', 'hex')` returns an empty buffer without an error, which would sign with a near-empty key. The function refuses to start (`500 misconfigured`, alert `stripe_config_invalid`) on a value that fails the pattern, and the RPC raises `CS401` for a stored value that fails it (never `CS422`, which is the caller's malformed input). One fixture file is read by **both** Vitest and pgTAP and pins the encoding. The values below were computed with Node on 2026-12-08:

| Item | Value |
|---|---|
| Key (hex) | `000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f` |
| Canonical string | `cc-stripe-v1\|evt_1TestEventA\|payment_intent.amount_capturable_updated\|pi_3TestIntentA\|pi_3TestIntentA\|123e4567-e89b-42d3-a456-426614174000\|18725\|usd\|requires_capture\|1796688000` |
| Expected signature (key decoded to bytes) | `6936da1725123b3b9fe4549ff861067fd5ad2db8101bd938a846d247f245d79d` |
| **Must NOT match** (hex text used as the key) | `f13afbc4d24474fbc4201e3b72ea8225716127ef1e6090c129cb5c1f83715912` |

The fixture holds both signatures: a builder that uses the hex text fails the first, and a test asserts the second is **not** produced. The fixture also holds the attach vector of §8.7 (same key; `cc-attach-v1|123e4567-e89b-42d3-a456-426614174000|pi_3TestIntentA|9b2f6f0e-1111-4222-8333-444455556666|1796688000` signs to `f03085b698dc0a0b781eede5cb7e32509d76128c212ac185989835fbdbec1e8b`; hex text as the key gives `b65a4888c593687831d0d511a6c54679f9fcb9ba01527c829c3b496501c4ff4c`). The test key is a fixture and is never used anywhere else.

**Steps inside the RPC** (cheap checks first, so anonymous spam costs little):
1. Format and length checks on every argument → else `CS422`.
2. `abs(extract(epoch from now()) - p_ts) <= 60` → else `CS408`.
3. Read `stripe_db_secret` (and `stripe_db_secret_next`, if present, for rotation) from `vault.decrypted_secrets`, check each against `^[0-9a-f]{64}$`, `decode(…, 'hex')` it, and recompute the HMAC with `extensions.hmac(…, 'sha256')` (key encoding: S4 above). Compare **in constant time in effect**: Postgres has no constant-time compare, so HMAC both the expected and the given value under a fresh random key (`extensions.gen_random_bytes(32)`) and compare those (06 §14). No match → `CS401`.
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
- **A PaymentIntent that is not a booking is ignored, not rejected** (decided). The payment event types also fire for other PaymentIntents on the platform account, for example the ones Stripe Billing creates for Plus, Host plan and Pro Boost invoices, which carry no `metadata.booking_id`. If the retrieved PaymentIntent has no `metadata.booking_id`, or the value is not a canonical lowercase UUID (we only ever write one), the function answers `200`, logs `ignored_no_booking` (event id and type, nothing else), and **does not call the RPC**. Sending it on would raise `CS422` and Stripe would retry a deterministic failure for 3 days. A well-formed UUID that matches no booking still goes to the RPC and is recorded as `rejected_not_found`. No alert for the ignore (subscription invoices would raise one every month); the guard against our own code losing the metadata is a Vitest test that `bookings-create` always sets it, and §8.7 check 2, which would refuse any later capture.
- **The exception is a dispute.** A `charge.dispute.created` whose expanded PaymentIntent has no booking id is also answered `200` with no RPC call, but it **raises the alert `dispute_without_booking`**: a real dispute on a subscription charge still needs the lead to answer it in the Dashboard before the deadline.
- A dispute before its capture is applied raises `CS409` (§3 step 7), so Stripe retries. Events can arrive in any order [S2]; the status-based table makes that harmless.
- `secured` on a booking whose `status` is `expired` or `cancelled` sets `payment_status` (it is true) but **never changes `status`**. Outcome `needs_cancel`; the path is §8.4.
- `payment_status` `secured` → `cancelled` while the job is still `requested`, `accepted` or `in_progress` means a lost hold (for example it lapsed). Outcome `applied`, plus an alert `stripe_hold_lost`; `status` is not changed.
- A captured amount smaller than the authorised one is normal (a late-cancellation fee): the capture RPC stores the intended `capture_cents` first, and only that exact amount is accepted.

#### 4.2 Account status word

The function derives one word from the retrieved Account and sends it as `p_status`: `enabled` (`charges_enabled` and `payouts_enabled`), `restricted` (`details_submitted` but not both enabled), or `pending` (not `details_submitted`). `accept_job` requires the pro's `payout_status = 'enabled'`. Account state is a level, not a progression, so it can go back to `restricted`. Order is kept by `p_ts` (set after the Stripe GET returns) against `pros.stripe_synced_at`; a residual race of a few milliseconds between two simultaneous account events is accepted, and the next `account.updated` repairs it [A]. The function also checks that `event.account` equals the retrieved Account's `id`. **A mismatch, or a missing `event.account` on the Connect route, is answered `200` with the alert `account_mismatch`; the RPC is not called and no ledger row is written** (decided). It is a signed event that contradicts itself, and a retry of the same bytes can never change that, which is the same class as `stripe_object_not_found` (§2). `500` would only make Stripe retry for 3 days. Nothing is lost: there is no ledger row, so a resend after a fix needs no manual delete, and `account.updated` is a level that the next event repairs.

The webhook stays **read-only toward Stripe** (D9).

### 5. Results and error mapping

| Situation | RPC | Function answers | Stripe |
|---|---|---|---|
| Applied, stale, duplicate | returns outcome (committed) | `200 {received:true}` | done |
| Not found, mismatch, `needs_cancel` | records the outcome, returns it (committed) | `200`, logs and alerts the code | done; a retry could never match |
| No `metadata.booking_id` (or not a UUID) on a payment event; `event.account` ≠ the retrieved account id (§4, §4.2) | not called | `200`; logged `ignored_no_booking`, no alert for a payment event; alert `dispute_without_booking` for a dispute; alert `account_mismatch` | done; a retry of the same bytes could never change it |
| Bad DB signature (`CS401`), stale call (`CS408`), bad input (`CS422`) | raises | `500 internal`, alert | retries for up to 3 days, enough to fix a secret mismatch or a mapping bug |
| Not ready yet (`CS409`: stored PaymentIntent id still null, or a dispute before its capture) | raises (ledger row rolled back) | `503 retry_later`, alert if it persists over 1 hour | retries |
| Transient: `40001`, `40P01`, `55P03`, `57014`, class `08`, `53`, network error | raises / fails | `503 retry_later` | retries |
| Signature fails in the function | not called | `400 invalid_signature` | retries, then gives up |

Every "alert" in this table and in §1 is the §8.8 mechanism: an `audit` Blobs entry shown in the console, with Stripe's emails and a weekly SQL check as backstops.

The function answers 2xx **only after the RPC has returned**, that is, after commit, except for ignored types and missing objects, which never touch the database. It logs the event id, type, outcome and a request id; never the body, the signature header, amounts with personal data, or any secret.

After a fix, a recorded rejection can be replayed only if the lead deletes its ledger row in the SQL editor and resends the event: from the Dashboard within **15 days** of the event, or with the Stripe CLI within **30 days** (§8.6).

### 6. Secrets

| Name | Where | Notes |
|---|---|---|
| `STRIPE_WEBHOOK_SECRET` | Netlify, Functions scope | The "Your account" endpoint (`/api/stripe-webhook`), one per mode. **Not** in Vault any more (option B is gone) |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | Netlify, Functions scope | The "Connected accounts" endpoint (`/api/stripe-webhook-connect`), one per mode. A name only; the lead creates the value in the Stripe Dashboard (§8.3) |
| `STRIPE_RESTRICTED_KEY` | Netlify, Functions scope | Read-only restricted key (§8.2); the live key in Production only, a test key elsewhere |
| `STRIPE_DB_SECRET` | Netlify, Functions scope, **and** Supabase Vault (`stripe_db_secret`) of the matching project | 32 random bytes as 64 lowercase hex characters (for example `openssl rand -hex 32`), made by the lead; the HMAC key is the decoded bytes (§3, S4). **Not** a Stripe secret. Production and preview have different values, each matching its own Supabase project. Used for `apply_stripe_event` and for `attach_payment` (§8.7, a different canonical prefix) |

Rotation of `STRIPE_DB_SECRET`: add the new value to Vault as `stripe_db_secret_next` → set it in Netlify (functions pick it up on the next deploy: 1 deploy) → move it to `stripe_db_secret` and delete `_next`. During the overlap the RPC accepts either value. Both are the same 64-hex-character form.

#### 6.1 Which Netlify context holds which value (S3)

Deploy previews and branch deploys build and run code from branches, so any live Stripe value in those contexts is readable by branch code. Rule: **every live Stripe value is set in the Production context only.**

| Name | Production context | Deploy previews, branch deploys, local dev |
|---|---|---|
| `STRIPE_SECRET_KEY` | live key (`rk_live_…`, Write permissions) | test key (`sk_test_…` or `rk_test_…`) |
| `STRIPE_RESTRICTED_KEY` | live read-only key (`rk_live_…`) | test read-only key (`rk_test_…`) |
| `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET` | the two live `whsec_…` values | the two test-mode `whsec_…` values, **only** on the one stable branch deploy that Stripe's test endpoints point at (§8.3) |
| `STRIPE_DB_SECRET` | production value (matches the production Supabase project) | a different value, matching the preview Supabase project |

Two code rules make a wrong setting fail closed instead of silently running in the wrong mode:
1. **`stripeMode()` accepts exactly `rk_live_` and `rk_test_`** on `STRIPE_RESTRICTED_KEY`. Any other prefix (`sk_…`, `whsec_…`, a typo, empty, missing) throws; the function answers `500 misconfigured` and raises `stripe_config_invalid` (§8.8). It never guesses a default mode.
2. **Live is allowed only in the Production context; test is allowed everywhere** (before go-live, Production holds the test values too, and a test key in Production moves no real money). A live key in any other context throws the same way. The write client in `_lib/stripe-writes.ts` (§8.7) calls the same function and also requires that `STRIPE_SECRET_KEY` has the same mode (`sk_live_` or `rk_live_` for live, `sk_test_` or `rk_test_` for test). The deploy context is read from the Netlify Functions context object **[A: Nell confirms the exact property, `context.deploy.context`, and that it is set at run time]**; if it is absent, the function treats the context as unknown and throws.

Tessa's tests: each bad prefix, a live key in each non-Production context, a restricted key and write key of different modes, and an unknown context give `500` and make no Stripe call; the CI secret scan already blocks `sk_live_`, `rk_live_` and `whsec_` value shapes in the repo. Nell checks in the Netlify UI, once, that no live value is visible to Deploy previews or Branch deploys.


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
- `attach_payment(p_booking_id, p_intent_id, p_ts, p_sig)`: the client no longer supplies the PaymentIntent id; the function does, with an HMAC proof (§8.7). It replaces the 03 §5.3 draft `attach_payment(booking_id, stripe_id)`.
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

1. **Prevention (partial).** When `create_booking` expires the caller's stale unpaid rows it returns their stored PaymentIntent ids, and `bookings-create` cancels each (idempotency key `booking-<id>-release`). `bookings-cancel` does the same for a `requested` booking. **Every one of these cancels goes through the §8.7 helper**, never a direct Stripe call. A cancelled PaymentIntent cannot be paid late. Expiry is lazy, so this does not catch every case.
2. **The fix: the customer's own cancel path.** `bookings-cancel` also accepts the customer's own booking with `status in ('expired','cancelled')` and `payment_status = 'secured'`. It calls the narrow RPC `release_hold(booking_id)` with the user's token (checks `auth.uid()` is the customer, those two conditions, and `captured_cents is null`), then `paymentIntents.cancel(id, { idempotencyKey })`. The function does **not** write payment state: the `payment_intent.canceled` event moves `payment_status` to `cancelled` through the webhook. The return page triggers this automatically when it sees `expired` plus `secured` (Piper); EN/ES copy: "We released your card hold" (Wren).
3. **Mandatory check before any Stripe write on a stored id** (cancel here, and every capture and refund): §8.7. It is no longer only a check for this path (Argus, S9): the stored id is function-written under a proof, **and** every write re-checks the PaymentIntent.
4. **Backstop.** The alert reaches the lead, who can cancel in the Dashboard. Otherwise the hold lapses by itself: online card authorisations last about 7 days (some card types differ) [S8].
5. **Not in v1:** a daily `release-stale-holds` scheduled job. It has no user, so it needs its own HMAC-checked RPC and the lead's approval under O7.

#### 8.5 Maximum amount

`MAX_PAYMENT_CENTS = 500000` ($5,000) **[A]**. The largest guide price in 01 is about $650 (deep clean, larger home) and the average order is $175, so the cap is about 7 times the largest normal job. It is one number with three users:

- `create_booking` refuses a total above it with `amount_too_large` (422, "contact support@cleanconnect.com"; EN/ES copy by Wren). A booking is therefore never accepted and later rejected by the webhook.
- `apply_stripe_event` format check (`1 ≤ amount ≤ 500000`) and the function's own check before any HMAC.
- One SQL function `public.max_payment_cents()` returns it for both RPCs; the TypeScript constant and the SQL value are both asserted against one shared fixture number (grants and test below). **Grants (S8):** `max_payment_cents()` is a new function in `public`, and Supabase grants `execute` on new `public` functions to `anon` by default. The migration runs `revoke execute on function public.max_payment_cents() from public, anon, authenticated;`. It is **not** on the named `anon` exception list of the 06 §13 catch-all test (that list stays `apply_stripe_event`, `keepalive`, `quote_price`). `create_booking` and `apply_stripe_event` are `security definer` and run as the owner, so they can still call it; nothing needs to call it through the API. The equality test uses one fixture value instead: pgTAP (running as the database owner) asserts `max_payment_cents()` equals the number in the shared payments fixture, and Vitest asserts the TypeScript constant equals the same number. pgTAP also asserts that `anon` and `authenticated` get `42501` on it. Raising the cap is one migration plus one deploy, never one side alone: an event above the cap is `CS422`, which Stripe would retry for 3 days. Partial captures and dispute amounts are below the cap by construction. Marco may change the number.

#### 8.6 Retries and resends (verified, [S2] [S4])

- **Live mode:** Stripe retries an undelivered event for up to **3 days** with exponential back-off. **Sandbox:** 3 tries over a few hours, so a failing preview must be resent by hand. If an endpoint is disabled or deleted when a retry is due, further retries stop.
- **Manual resend:** Dashboard "Resend" works for up to **15 days** after the event was created; the CLI (`stripe events resend <evt> --webhook-endpoint=<we_...>`) for up to **30 days**. A manual resend does not cancel the automatic retries.
- **Backlog after an outage:** List Events with `ending_before`, `types` and `delivery_success=false`; Stripe only returns events created in the last **30 days**. So 30 days is the hard recovery limit.
- **What it means here:** (1) any raise rolls back the ledger row, so a retry is processed again; `applied`, `stale` and `rejected_*` rows are final and a resend answers `duplicate` until the lead deletes the row (§5). (2) Each delivery, retry or resend is signed with a fresh timestamp, so the 300 s tolerance and the 60 s RPC window pass **[A]**; the RPC's `ts` is the call time in any case. (3) Because the table is status-based and re-fetches, a later event for the same object also repairs a missed one. (4) Persistent `5xx` or `503` for over 1 hour alerts the lead, well inside the 3 days.

#### 8.7 Stripe writes on a stored PaymentIntent id (S9, decided)

**The problem.** Under D6 the function and the customer's browser hold the same thing, the customer's user token. Any RPC the function may call, the customer can call straight through Supabase REST with arguments of their choice. A client-chosen PaymentIntent id stored on a booking would make our write key cancel or capture **someone else's** PaymentIntent. Money cannot reach the attacker (destination and amounts are fixed on the PaymentIntent), but a stranger's card hold could be cancelled.

**Decision: two layers, both required.** Either one alone leaves a gap: the proof does not help if `STRIPE_DB_SECRET` leaks, and the check does not stop a wrong id from being stored.

**Layer 1: the function writes the id, and the browser cannot.** The client never sends a PaymentIntent id. The function creates the PaymentIntent, then calls

```sql
public.attach_payment(p_booking_id uuid, p_intent_id text, p_ts bigint, p_sig text) returns void
  language plpgsql security definer set search_path = ''
-- revoke all on function ... from public, anon, authenticated; grant execute ... to authenticated;
```

with the id it just received from Stripe and a proof: HMAC-SHA256 under `STRIPE_DB_SECRET` (key encoding as in §3) over `cc-attach-v1|<booking_id>|<intent_id>|<customer_id>|<ts>`, where `customer_id` is the verified user id and `ts` is the call time. Inside the RPC, in this order: `auth.uid()` not null → formats (`^pi_[A-Za-z0-9]{1,255}$`, canonical UUID) → `|now − ts| ≤ 60 s` (`CS408`) → the HMAC, with `auth.uid()` as `customer_id` and the same compare as §3 step 3 (`CS401`) → the booking exists and `customer_id = auth.uid()` (else `not_found`) → `status = 'requested'` and under 30 minutes old → the id is stored **once** (the same id again is a no-op; a different id raises `payment_already_attached`, 409). A browser has no `STRIPE_DB_SECRET`, so a direct REST call cannot produce a valid `p_sig` and fails with `CS401`. The proof is bound to the user, the booking and a 60 s window. `attach_payment` is not executable by `anon`, so the named exception list is unchanged. The function returns the Stripe client secret to the browser **only after** `attach_payment` succeeds, so an unattached intent can never be confirmed. If `attach_payment` fails, the function cancels the intent it just created (its id comes from the Stripe response in this same request, never from the browser or the database; idempotency key `booking-<id>-release`) and answers `503 payment_unavailable`.

**Layer 2: one helper in front of every Stripe write on an id read from the database.** `netlify/functions/_lib/stripe-writes.ts` is the only file that reads `STRIPE_SECRET_KEY` and the only one that calls `paymentIntents.cancel`, `paymentIntents.capture` or `refunds.create`. Its write functions (`cancelIntent`, `captureIntent`, and later `refundIntent`) accept only a `VerifiedIntent`, a branded type that only two functions can return: `checkStoredIntent()` (below) and `fromCreated()` (for the intent created in the same request). A path cannot skip the check, because the write function does not compile without its result.

`checkStoredIntent(booking, action)` retrieves the PaymentIntent with the **read-only** `STRIPE_RESTRICTED_KEY`, so the write key is used only after every check passes. `booking` is read in the same request under the user's token (RLS). All of these must hold:

1. `pi.id` equals the stored id.
2. `pi.metadata.booking_id` equals this booking's id (string compare of canonical lowercase UUIDs).
3. `pi.currency === 'usd'`.
4. `pi.amount === total_cents`.
5. For `capture`: `capture_cents` is set (stored earlier by `complete_job` or `cancel_booking`) and `1 ≤ capture_cents ≤ pi.amount_capturable`. For `refund` (later): `pi.amount_received === captured_cents` and the refund amount is at most `captured_cents`.

| Write path | Action | On a failed check |
|---|---|---|
| `bookings-create`: cancel the caller's stale unpaid rows | `cancel` | skip that id, alert, carry on: the new booking is never blocked by an old row, and only the attacker's own row is skipped |
| `bookings-cancel`: a `requested` booking | `cancel` | `409 payment_mismatch` |
| `bookings-cancel` through `release_hold`: `expired` or `cancelled` plus `secured` (§8.4) | `cancel` | `409 payment_mismatch` |
| `complete_job` | `capture` | `409 payment_mismatch` |
| `cancel_booking` (late-cancellation fee) | `capture` | `409 payment_mismatch` |

On a failed check: **no Stripe write is made**, the answer is `409 payment_mismatch` with no detail (the browser learns neither which check failed nor anything about the other intent), and the alert `stripe_write_mismatch` (§8.8) records the booking id, the action, the route and the **name** of the failed check (never the other intent's id). A retrieve that fails with Stripe 5xx, a timeout or 429 is `503 payment_unavailable` with no write (the client may retry); a `404` for the stored id counts as a failed check. Order in each handler: guard → the RPC that stores `capture_cents` (where it applies) → `checkStoredIntent` → the Stripe write with its idempotency key → respond. Cost: one extra GET per Stripe write, well inside the 60 s limit. The webhook never imports this module (it stays read-only toward Stripe, D9).

**Tests (Tessa).** *Vitest:* a source scan fails if any file under `netlify/functions/` other than `_lib/stripe-writes.ts` mentions `paymentIntents.cancel`, `paymentIntents.capture`, `refunds.create` or `STRIPE_SECRET_KEY`, or if the webhook core or either webhook route imports `stripe-writes`; and **one behaviour test per row of the table above**: a PaymentIntent with another booking's `metadata.booking_id`, one in `eur`, and one with a different amount each give `409` (the sweep skips) with **zero** write calls on the Stripe mock; a retrieve that fails gives `503` and no write. *pgTAP (`attach_payment`):* no signature or a wrong one → `CS401`; `ts` 61 s old or ahead → `CS408`; a signature made for booking A used on booking B → `CS401`; a signature made for another user's id → `CS401`; another customer's booking → `not_found`; a second, different id → `payment_already_attached`; the same id twice → no-op; a booking over 30 minutes old or not `requested` → refused; `anon` → `42501`.

#### 8.8 Alerts (S2, decided)

"Logged and alerted" needs a place a person will see it. Netlify Free keeps function logs for **1 day**, so logs alone are not a channel. There are three channels, and none depends on another:

1. **The `audit` Blobs store, shown in the console.** The function calls `raiseAlert(kind, ctx)` (`_lib/alerts.ts`), which writes one entry with strong consistency, key `alerts/<kind>/<event id, or the yyyymmddhh hour when there is none>`. A Stripe retry of the same event overwrites the entry and raises its `count` instead of adding a new one. Value: `{ kind, ts, count, route, event_id?, booking_id?, request_id, code, read_at }`. **Never** the body, the signature header, a secret, an amount, a PaymentIntent id or personal data. The Agent Console (Linus) shows unread alerts to `super_admin` as a badge and a list, and sets `read_at` when one is acknowledged; entries older than 90 days are deleted when the list is opened. If the Blobs write fails, the function logs `alert_write_failed` and keeps its HTTP answer, so a Blobs outage never turns a good event into a Stripe retry; channels 2 and 3 still cover it.
2. **Stripe's failure emails to the lead.** This is the backstop for what the function cannot report about itself (it is down, or answering 5xx). The page `docs.stripe.com/webhooks` read on 2026-12-08 describes the retries and the Event deliveries tab but **does not mention failure emails [A]**. The lead therefore checks the Dashboard (webhook endpoints, notification settings) on all four endpoints (two routes, two modes) and tells Penny what exists, so this ADR can be corrected if there is no email.
3. **A weekly SQL check** by the lead in the SQL editor, every Monday and after any outage. Two queries (the lead reads tables with no API grants as the database owner):

```sql
-- 1. Ledger rows that need a person. 'duplicate' is never stored (the RPC returns it with no row).
--    A 'pending' row cannot normally exist: the insert commits only together with its final outcome.
select outcome, count(*) as n, min(created_at) as first_seen
from public.stripe_events
where created_at > now() - interval '8 days'
  and outcome not in ('applied', 'stale')
group by outcome order by n desc;

-- 2. Card holds nobody released (the needs_cancel path of 8.4).
select id, status, payment_status, created_at
from public.bookings
where payment_status = 'secured' and status in ('expired', 'cancelled')
  and captured_cents is null and created_at < now() - interval '1 hour';
```

| Alert kind | Raised when | What the lead does |
|---|---|---|
| `payload_too_large` (S5) | `413` on either route | Look at the event in the Dashboard. If it is a real Stripe event, raise the cap for that route or switch that endpoint to thin events |
| `stripe_config_invalid` (S3, S4) | `stripeMode()` or the `STRIPE_DB_SECRET` pattern check throws | Fix the env var; every request is `500` until then |
| `account_mismatch` | `event.account` differs from the retrieved Account's id, or is missing on the Connect route | Check the endpoint's "Events from" setting and the route wiring; the next `account.updated` repairs the state |
| `dispute_without_booking` | a dispute whose PaymentIntent has no `metadata.booking_id` (for example a subscription charge) | Answer it in the Dashboard before its deadline |
| `stripe_object_not_found` | a correctly signed event for an object that does not exist | Treat as a possible leaked webhook secret: rotate (§7) |
| `db_secret_mismatch` | the RPC raises `CS401` | `STRIPE_DB_SECRET` differs between Netlify and Vault; fix. Stripe retries for 3 days |
| `db_bad_input` | `CS408` or `CS422` | A mapping bug or a clock problem; fix and deploy |
| `rejected_not_found`, `rejected_mismatch` | a recorded outcome | Investigate; replay after a fix per §5 |
| `stripe_hold_unreleased` | outcome `needs_cancel` | The customer's cancel path releases it (§8.4); otherwise cancel in the Dashboard |
| `stripe_hold_lost` | `secured` → `cancelled` while the job is `requested`, `accepted` or `in_progress` | Contact the customer |
| `retry_persistent` | the same event id has answered `500` or `503` for over **1 hour** (first failure time kept in `audit` key `pending/<event_id>`, deleted on success) | Check Supabase and Stripe status, then the function |
| `stripe_write_mismatch` (S9) | the §8.7 helper refused a write | Treat as abuse; ask Argus to review the account |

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
- `attach_payment` carries an HMAC proof (a second use of `STRIPE_DB_SECRET`, with its own canonical prefix), and every Stripe write on a stored id costs one extra GET (§8.7).
- The console gets an alerts list and the lead a weekly SQL check (§8.8); that is a small, real routine, not automation.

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

- **Function (Vitest, Stripe mocked, headers from `generateTestHeaderString`):** body over 64 KB → 413 before any HMAC; missing, bad, 301 s-old **or 301 s-future** signature → 400 and no RPC call; a payment type sent to the Connect route (or `account.updated` to the payment route) → 200, no RPC call; `event.livemode` not matching the context → 200, no RPC call; a non-allow-listed type → 200, no RPC call; a dispute is fetched with `expand[]=payment_intent`; the Stripe key used for retrieval is `STRIPE_RESTRICTED_KEY`, never `STRIPE_SECRET_KEY`; RPC `CS409` → 503; the RPC receives the **retrieved** amount and status, not the event's; Stripe retrieve 5xx → 503; RPC `CS401` → 500; RPC `40001` → 503; 2xx only after the RPC resolves; logs contain no body, header or secret. **Added for the S-findings:** a 413 writes the `payload_too_large` alert and still answers `413` before any HMAC work (S5); `stripeMode()` throws on `sk_live_`, `whsec_`, empty, missing and a live key in a non-Production context, and the route answers `500` with `stripe_config_invalid` and makes no Stripe or RPC call (S3); a `STRIPE_DB_SECRET` that is not 64 lowercase hex characters throws; the signature builder reproduces the shared fixture value with the decoded key and does **not** produce the hex-text value (S4); each alert kind in §8.8 writes one entry with no body, header, secret, amount or PaymentIntent id, a retry overwrites it and raises `count`, and a failing Blobs write leaves the HTTP answer unchanged (S2); the §8.7 tests; a payment event whose PaymentIntent has no `metadata.booking_id`, or a non-UUID one, gives `200`, no RPC call and no alert; a dispute in the same case gives `200`, no RPC call and the `dispute_without_booking` alert; `event.account` different from the retrieved Account id (and a missing one) gives `200`, no RPC call and the `account_mismatch` alert; `bookings-create` always puts `metadata.booking_id` on the PaymentIntent it creates.
- **pgTAP:** `authenticated` cannot execute (`42501`); `anon` with a wrong signature → `CS401`; `ts` 61 s old or 61 s ahead → `CS408`; an altered field under the old signature → `CS401`; a bad format (a `|` in a field, a non-UUID booking id, an amount of 0 or 500001, a currency that is not three lowercase letters) → `CS422`; a non-allow-listed type → `CS422`; the same event id twice → `duplicate`, one change; wrong PaymentIntent id, wrong amount, or a well-formed non-`usd` currency (`eur`) → `rejected_mismatch`, booking unchanged; stored PaymentIntent id null → `CS409` and no ledger row; `succeeded` with `amount_received` different from `capture_cents` (or `capture_cents` null) → `rejected_mismatch`; a dispute before `captured` → `CS409`; a dispute on a `cancelled` booking → `disputed_at` set, `status` still `cancelled`; a backward move (`captured` then `requires_capture`) → `stale`; an older `account.updated` after a newer one → `stale`; a secured payment for an `expired` or `cancelled` booking → `needs_cancel`, not revived; `create_booking` and the RPC share one cap (`max_payment_cents()` equals the TypeScript constant); `stripe_db_secret_next` accepted during rotation; the shared test vector matches the TypeScript builder; the catch-all test lists `apply_stripe_event` as an allowed `anon` exception and **does not** list `max_payment_cents`; `anon` and `authenticated` get `42501` on `max_payment_cents()` while `create_booking` and `apply_stripe_event` still work (S8); the same fixture vector signs identically in SQL (decoded key, S4), and a stored secret that is not 64 hex characters raises `CS401`; the `attach_payment` cases in §8.7.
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
