# ADR 0002: Verify the Stripe webhook in a Netlify Function; write through an HMAC-checked RPC

- **Status:** Accepted for the verification location (lead decision 4, 2026-12-08; decision **D9** in [decisions.md](../decisions.md)). The database-write design below is **proposed**: Argus signs it off, Penny confirms the event list and transitions, Rowan writes the SQL. Built in phase 5 ([07](../07-build-plan.md)).
- **Date:** 2026-12-08
- **Author:** software-architect (Lloyd)
- **Replaces:** open item O2 ("option B", Stripe signature checked in SQL), and the Stripe-webhook paragraph under "Costs" in [ADR 0001](0001-no-supabase-secret-key.md).

## Context

- Stripe calls `POST /api/stripe-webhook` with no user token. The handler must move money state (payment secured, captured, failed, disputed; pro account enabled).
- D1: a static site plus Netlify Functions, **no other servers**. D6: **no Supabase secret key and no `service_role` anywhere**. So the function can only reach Postgres as `anon` (publishable key, no Bearer token).
- Lead decision 4: verify Stripe's signature in a secure server-side function, **not a database function**; keep the webhook secret out of the front end; process the event and touch the database **only after** the signature is verified.
- A Supabase Edge Function is the other "server-side function" the lead named. Supabase gives every Edge Function these values by default: `SUPABASE_SECRET_KEYS`, the legacy `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_DB_URL` (a direct Postgres connection) [S1]. They bypass RLS and we cannot remove them.
- Stripe events can arrive more than once and out of order; Stripe retries non-2xx answers for up to 3 days [S2].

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

`netlify/functions/stripe-webhook.ts`, synchronous, `POST /api/stripe-webhook`. In this order:

1. Method `POST` only.
2. Read the raw body as bytes, counting from the stream; over **64 KB** → `413 payload_too_large` (logged and alerted, 07 L-i). No HMAC, no parsing before this.
3. `stripe.webhooks.constructEvent(raw, header, STRIPE_WEBHOOK_SECRET, 300)`: raw body, the `Stripe-Signature` header, **300 s** tolerance. Any failure (missing header, bad signature, old timestamp) → `400 invalid_signature`. Nothing is parsed or written before this succeeds; `constructEvent` parses the JSON only after the HMAC matches.
4. Event type not on the allow-list (§4) → `200 {received:true}`, no database call. The Stripe endpoint is also subscribed to only those types.

`STRIPE_WEBHOOK_SECRET` lives only in Netlify env vars, **Functions scope**, one value per endpoint and mode. It is never in Vault, the repo, the bundle or logs.

### 2. The function re-fetches the object from Stripe (decided: yes)

For every allow-listed event, the function retrieves the object with a **restricted, read-only Stripe key** (`STRIPE_RESTRICTED_KEY`: read on PaymentIntents, Charges and Disputes, and connected accounts; nothing else; Penny confirms the exact permissions). It sends the RPC the **retrieved** values, not the event snapshot.

Why:
- **A leaked webhook secret is not enough.** A forged event, even with a valid signature, can only name an object id. What gets written comes from Stripe's API over TLS, authenticated by a different key.
- **Order stops mattering.** The RPC applies the object's current status, forward-only, so a late `amount_capturable_updated` after a capture is a harmless no-op.
- **Least privilege in code.** The handler that parses untrusted input holds a key that cannot capture, refund or pay out. Honest limit: Netlify scopes env vars by context, not by function, so `STRIPE_SECRET_KEY` is still present in the same environment. This limits what the webhook *code* can do, not what a full environment leak exposes.
- Cost: one Stripe GET per event (a dispute needs a second one for its PaymentIntent's `metadata.booking_id`), well inside the 60 s limit. No Netlify credit impact.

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

Every field is format-checked first (`^evt_[A-Za-z0-9]{1,255}$`, `^(pi|dp|acct)_[A-Za-z0-9]{1,255}$`, a canonical lowercase UUID, `0 ≤ amount ≤` Penny's maximum, `currency = 'usd'`, `^[a-z_]{1,40}$` for status), so no field can contain `|` and the string is unambiguous. One shared test vector is used by Vitest and pgTAP so the two builders cannot drift.

**Steps inside the RPC** (cheap checks first, so anonymous spam costs little):
1. Format and length checks on every argument → else `CS422`.
2. `abs(extract(epoch from now()) - p_ts) <= 60` → else `CS408`.
3. Read `stripe_db_secret` (and `stripe_db_secret_next`, if present, for rotation) from `vault.decrypted_secrets`. Recompute the HMAC with `extensions.hmac(…, 'sha256')`. Compare **in constant time in effect**: Postgres has no constant-time compare, so HMAC both the expected and the given value under a fresh random key (`extensions.gen_random_bytes(32)`) and compare those (06 §14). No match → `CS401`.
4. `p_type` on the allow-list → else `CS422` (defence in depth; the function filters first).
5. `insert into public.stripe_events (event_id, …) on conflict (event_id) do nothing`. No row inserted → return `duplicate`. **Each event id is applied once.**
6. Lock the target row `for update` (the booking by `p_booking_id`; for account events, the pro by `stripe_account_id`).
7. Match, or record a rejection: booking exists; its stored PaymentIntent id equals `p_intent_id`; `p_currency = 'usd'`; `p_amount_cents` **equals** the booking's `total_cents` for PaymentIntent events, and is **at most** `total_cents` for disputes.
8. Apply only the allowed **forward** transition for `(object kind, p_status)` (§4). Not forward → outcome `stale`.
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

### 4. Allow-list and transitions (starting point; Penny owns the final table)

| Event type | Retrieved object | Allowed forward change |
|---|---|---|
| `payment_intent.amount_capturable_updated` | PaymentIntent `requires_capture` | `requested` booking: set `payment_secured_at` |
| `payment_intent.succeeded` | PaymentIntent `succeeded` | mark captured (Penny's column) |
| `payment_intent.payment_failed`, `payment_intent.canceled` | PaymentIntent | mark payment failed or cancelled; never un-complete a job |
| `charge.dispute.created` | Dispute (plus its PaymentIntent) | flag the booking as disputed |
| `account.updated` | Account | update the pro's payout readiness (`charges_enabled`, `payouts_enabled`) |

A secured payment for a booking that is already `expired` never revives it: the outcome is `needs_cancel` and an alert fires. The webhook stays **read-only toward Stripe**; who cancels that intent (the customer's cancel path, a lead-approved scheduled job under O7, or a super_admin action) is Penny's design. An uncaptured hold also lapses on its own.

### 5. Results and error mapping

| Situation | RPC | Function answers | Stripe |
|---|---|---|---|
| Applied, stale, duplicate | returns outcome (committed) | `200 {received:true}` | done |
| Not found, mismatch, `needs_cancel` | records the outcome, returns it (committed) | `200`, logs and alerts the code | done; a retry could never match |
| Bad DB signature (`CS401`), stale call (`CS408`), bad input (`CS422`) | raises | `500 internal`, alert | retries for up to 3 days, enough to fix a secret mismatch or a mapping bug |
| Transient: `40001`, `40P01`, `55P03`, `57014`, class `08`, `53`, network error | raises / fails | `503 retry_later` | retries |
| Signature fails in the function | not called | `400 invalid_signature` | retries, then gives up |

The function answers 2xx **only after the RPC has returned**, that is, after commit, except for ignored types and missing objects, which never touch the database. It logs the event id, type, outcome and a request id; never the body, the signature header, amounts with personal data, or any secret.

After a fix, a recorded rejection can be replayed only if the lead deletes its ledger row in the SQL editor and resends the event from the Stripe Dashboard (Penny confirms the resend window).

### 6. Secrets

| Name | Where | Notes |
|---|---|---|
| `STRIPE_WEBHOOK_SECRET` | Netlify, Functions scope | One per endpoint and mode. **Not** in Vault any more (option B is gone). If Connect events use their own endpoint, it gets its own secret name (Penny) |
| `STRIPE_RESTRICTED_KEY` | Netlify, Functions scope | Read-only restricted key; the live key in Production only, a test key elsewhere |
| `STRIPE_DB_SECRET` | Netlify, Functions scope, **and** Supabase Vault (`stripe_db_secret`) of the matching project | 32 random bytes as hex, made by the lead. **Not** a Stripe secret. Production and preview have different values, each matching its own Supabase project |

Rotation of `STRIPE_DB_SECRET`: add the new value to Vault as `stripe_db_secret_next` → set it in Netlify (functions pick it up on the next deploy: 1 deploy) → move it to `stripe_db_secret` and delete `_next`. During the overlap the RPC accepts either value.

### 7. What an attacker with only the anon (publishable) key can and cannot do

**Can:** see that `apply_stripe_event` exists and call it with any arguments; make Postgres run format checks and, with a fresh `ts`, one HMAC per call (a load cost, like spamming `quote_price`; arguments are length-capped before any hashing).

**Cannot:** produce a valid `p_sig` without `STRIPE_DB_SECRET`; replay a captured call after 60 s, or apply it twice within 60 s (the event id is already in the ledger); change any field of a signed call (the HMAC covers them all); read the ledger, Vault or bookings through this function (it returns only an outcome word); set any amount (amounts are only compared); move a booking backwards or revive an expired one.

**If `STRIPE_DB_SECRET` leaks** (for example, a full Netlify environment leak, which also leaks the Stripe keys): the attacker can mint fresh calls, but only ones that match a real booking's stored PaymentIntent id, `total_cents` and `usd`, and only forward. The worst case is marking an unpaid booking as secured, which the capture step later exposes. Response: rotate `STRIPE_DB_SECRET`, `STRIPE_WEBHOOK_SECRET` and the Stripe keys per the release-and-incident skill, and review the ledger.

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
- An `expired` booking with a secured payment needs a cancel path outside the webhook (Penny).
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

- **Function (Vitest, Stripe mocked, headers from `generateTestHeaderString`):** body over 64 KB → 413 before any HMAC; missing, bad or 301 s-old signature → 400 and no RPC call; a non-allow-listed type → 200, no RPC call; the RPC receives the **retrieved** amount and status, not the event's; Stripe retrieve 5xx → 503; RPC `CS401` → 500; RPC `40001` → 503; 2xx only after the RPC resolves; logs contain no body, header or secret.
- **pgTAP:** `authenticated` cannot execute (`42501`); `anon` with a wrong signature → `CS401`; `ts` 61 s old or 61 s ahead → `CS408`; an altered field under the old signature → `CS401`; a bad format (a `|` in a field, a non-UUID booking id) → `CS422`; a non-allow-listed type → `CS422`; the same event id twice → `duplicate`, one change; wrong PaymentIntent id, amount or currency → `rejected_mismatch`, booking unchanged; a backward move → `stale`; a secured payment for an `expired` booking → `needs_cancel`, not revived; `stripe_db_secret_next` accepted during rotation; the shared test vector matches the TypeScript builder; the catch-all test lists `apply_stripe_event` as an allowed `anon` exception.
- **Manual, once, Stripe test mode on the preview project:** quote → book → hold → `payment_secured_at` set; the same event resent from the Dashboard → `duplicate`.

## Sources

- [S1] Supabase — Edge Functions secrets, "Default secrets": https://supabase.com/docs/guides/functions/secrets (raw `.mdx` read on 2026-12-08)
- [S2] Stripe — Webhooks (signature, 300 s tolerance, retries, ordering): https://docs.stripe.com/webhooks ; notes in `knowledge/payments-engineer/docs/stripe-webhooks-idempotency.md`
- Supabase — Vault (`vault.decrypted_secrets`): https://supabase.com/docs/guides/database/vault (raw `.mdx` read on 2026-12-08)
- Stripe — Restricted API keys: https://docs.stripe.com/keys#limit-access
