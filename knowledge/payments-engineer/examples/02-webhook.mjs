// Example 2: the Stripe webhook as a Netlify Function, built to ADR 0002 (decision D9).
// Sources: https://docs.stripe.com/webhooks (raw body, constructEvent, 300 s tolerance, retries for up to 3 days)
//          https://docs.stripe.com/connect/webhooks (two endpoints: "Your account" and "Connected accounts")
//          https://docs.stripe.com/keys#limit-access (restricted keys)
//          docs/adr/0002-stripe-webhook-verification.md in this repository (sections 1 to 6 and 8).
//
// Order of work, and why:
//   1. POST only.
//   2. Read the raw body as bytes, counting from the stream; over 64 KB -> 413 (no HMAC work before this).
//   3. stripe.webhooks.constructEvent(raw, header, secret, 300) -> 400 on any failure. constructEvent rejects only OLD
//      timestamps, so we also refuse a header timestamp more than 300 s in the FUTURE (|now - t| > 300 -> 400).
//      Nothing is parsed or written before this succeeds.
//   4. event.livemode must match the mode -> else 200, no DB call. The mode comes from stripeMode(): STRIPE_RESTRICTED_KEY must
//      start with rk_live_ or rk_test_ (anything else throws), and a LIVE key is allowed only in the Production deploy
//      context (a live key anywhere else, or with an unknown context, throws). So it is not just a prefix read. A throw, or a
//      STRIPE_DB_SECRET that is not 64 lowercase hex characters, is 500 misconfigured plus the alert stripe_config_invalid.
//   5. Type not on THIS route's allow-list -> 200, no Stripe call, no DB call. Two routes share this module:
//      payments (/api/stripe-webhook) and Connect (/api/stripe-webhook-connect), each with its own secret and allow-list.
//   6. Re-fetch the object from Stripe with a READ-ONLY restricted key. What is written comes from this retrieved
//      object, never from the event body, so a forged or reordered event cannot set state. The retrieved STATUS
//      decides what the amount means (ADR section 4.1), not the event type.
//      Three outcomes that are NOT errors, so Stripe must not retry them (ADR section 8.8): a PaymentIntent with no valid
//      metadata.booking_id is not ours (a Stripe Billing invoice, say): 200, a log line, no RPC call. A dispute with no
//      booking: 200 plus the alert dispute_without_booking. An event.account that is not the retrieved account: 200 plus the
//      alert account_mismatch.
//   7. Call public.apply_stripe_event as `anon` (publishable key, no user token, no secret key: D6) with typed fields,
//      a timestamp and an HMAC-SHA256 over a canonical string. STRIPE_DB_SECRET is 64 lowercase hex characters and the
//      HMAC key is the DECODED 32 bytes, never the hex text (ADR section 3); the pattern is checked first because
//      Buffer.from('zz', 'hex') silently gives an empty key. The RPC keeps the ledger (each event id once, in the
//      database), so this function holds NO state: a cold start or a failed attempt loses nothing.
//   8. Answer 2xx only after the RPC has returned (the database has committed). Any failure that a retry could fix is
//      5xx, so Stripe redelivers for up to 3 days. An event is never "marked seen" before it is applied.
//
// Everything outside the function (Stripe, Supabase, the clock, the logger) is injected, so the tests make no
// network calls. In the app each route is a thin file (netlify/functions/stripe-webhook.ts and
// stripe-webhook-connect.ts) over one shared core; here both live in one file.
import Stripe from 'stripe';
import { createHmac, randomUUID } from 'node:crypto';

export const MAX_BODY_BYTES = 64 * 1024;
export const TOLERANCE_SECONDS = 300;
export const MAX_PAYMENT_CENTS = 500_000;          // ADR section 8.5: one number shared with create_booking and the RPC
const DB_SECRET_PATTERN = /^[0-9a-f]{64}$/;        // 32 random bytes as lowercase hex (ADR section 3)

// Allow-lists per route (ADR section 4). Keep in step with the SQL allow-list inside apply_stripe_event.
export const PAYMENT_TYPES = new Set([
  'payment_intent.amount_capturable_updated',
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
  'charge.dispute.created',
]);
export const CONNECT_TYPES = new Set(['account.updated']);
export const ALLOWED_TYPES = new Set([...PAYMENT_TYPES, ...CONNECT_TYPES]);

// Formats the RPC checks first (ADR section 3). No field may contain "|", so the canonical string is unambiguous.
const FORMAT = {
  event_id: /^evt_[A-Za-z0-9]{1,255}$/,
  type: /^[a-z_.]{1,80}$/,
  object_id: /^(pi|dp|acct)_[A-Za-z0-9]{1,255}$/,
  intent_id: /^pi_[A-Za-z0-9]{1,255}$/,
  booking_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  currency: /^[a-z]{3}$/,            // a well-formed non-usd currency is a mismatch the RPC records, not bad input
  status: /^[a-z_]{1,40}$/,
};

const RPC_OUTCOMES = new Set(['applied', 'stale', 'duplicate', 'rejected_not_found', 'rejected_mismatch', 'needs_cancel']);
const ALERT_OUTCOMES = new Set(['rejected_not_found', 'rejected_mismatch', 'needs_cancel']);
const BAD_CALL_CODES = new Set(['CS401', 'CS408', 'CS422']);   // bad signature, stale call, bad input: 500
const DB_SECRET_CODE = 'CS401';
const NOT_READY_CODE = 'CS409';                                // stored PaymentIntent id still null, or a dispute before its capture: 503
const TRANSIENT_CODE = /^(40001|40P01|55P03|57014|08.{3}|53.{3})$/;

// One builder, one test vector shared with the pgTAP test (ADR section 3), so TypeScript and SQL cannot drift. Nulls become ''.
export function canonicalString(f) {
  return ['cc-stripe-v1', f.event_id, f.type, f.object_id, f.intent_id ?? '', f.booking_id ?? '',
    f.amount_cents ?? '', f.currency ?? '', f.status, f.ts].join('|');
}
// The HMAC key is the 32 DECODED bytes of the 64-hex secret. Pattern first: a typo must throw, not sign with a short key.
function dbKey(secretHex) {
  if (typeof secretHex !== 'string' || !DB_SECRET_PATTERN.test(secretHex)) throw new Error('STRIPE_DB_SECRET must be 64 lowercase hex characters');
  return Buffer.from(secretHex, 'hex');
}
const hmacHex = (secretHex, canonical) => createHmac('sha256', dbKey(secretHex)).update(canonical, 'utf8').digest('hex');
export const signFields = (secretHex, f) => hmacHex(secretHex, canonicalString(f));

// The proof bookings-create sends to public.attach_payment (ADR section 8.7): the same key and a different prefix, bound to
// the booking, the PaymentIntent the function just created, the verified user and the call time. The webhook never uses it;
// it lives here so one file shows both signatures and the tests pin both vectors.
export const attachCanonical = (a) => ['cc-attach-v1', a.booking_id, a.intent_id, a.customer_id, a.ts].join('|');
export const signAttach = (secretHex, a) => hmacHex(secretHex, attachCanonical(a));

function validFields(f) {
  const ok = (name, value, optional) => (value == null ? optional : FORMAT[name].test(String(value)));
  const isAccount = f.object_id?.startsWith('acct_');
  return ok('event_id', f.event_id) && ok('type', f.type) && ok('object_id', f.object_id) && ok('status', f.status)
    && ok('intent_id', f.intent_id, isAccount) && ok('booking_id', f.booking_id, isAccount) && ok('currency', f.currency, isAccount)
    && (isAccount ? f.amount_cents == null
      : Number.isInteger(f.amount_cents) && f.amount_cents >= 1 && f.amount_cents <= MAX_PAYMENT_CENTS)
    && Number.isInteger(f.ts);
}

// Reads at most `max` bytes from the stream. null means "too large". The header is only an early exit.
async function readCapped(req, max) {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// The "t=" value of a Stripe-Signature header, in seconds, or null.
const headerTimestamp = (header) => {
  const t = /(?:^|,)\s*t=(\d{1,12})(?:,|$)/.exec(header)?.[1];
  return t === undefined ? null : Number(t);
};

const json = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

// Stripe SDK errors carry statusCode, code and type.
const isTransientStripe = (e) => e?.statusCode >= 500 || e?.statusCode === 429 || e?.statusCode === 408
  || ['StripeConnectionError', 'StripeRateLimitError', 'StripeAPIError'].includes(e?.type);
const isMissingObject = (e) => e?.statusCode === 404 || e?.code === 'resource_missing';

// Thrown when the retrieved object does not have the shape we map. Our mapping is wrong: 500, Stripe retries while we fix it.
class BadShape extends Error {}
// Thrown when event.account is not the retrieved account's id: recorded and alerted, 200 (a retry would give the same answer).
class AccountMismatch extends Error {}

// A booking id is ours only if it is a canonical UUID in metadata.booking_id; anything else is treated as absent.
const bookingIdOf = (metadata) => {
  const v = metadata?.booking_id;
  return typeof v === 'string' && FORMAT.booking_id.test(v) ? v : null;
};

// Map the retrieved Stripe object to the RPC fields. Money is integer cents from the RETRIEVED object. The retrieved
// status picks which Stripe field "amount_cents" means (ADR section 4.1), so the one signed number is the one compared.
function intentFields(event, pi) {
  const amount = { requires_capture: pi.amount_capturable, succeeded: pi.amount_received }[pi.status] ?? pi.amount;
  return { event_id: event.id, type: event.type, object_id: pi.id, intent_id: pi.id,
    booking_id: bookingIdOf(pi.metadata), amount_cents: amount, currency: pi.currency, status: pi.status };
}

async function retrieveFields(stripeRead, event) {
  const ref = event.data?.object;
  if (event.type === 'charge.dispute.created') {
    // One call: the dispute with its PaymentIntent expanded (Dispute.payment_intent is expandable), which carries metadata.booking_id.
    const dp = await stripeRead.disputes.retrieve(ref.id, { expand: ['payment_intent'] });
    if (typeof dp.payment_intent !== 'object' || dp.payment_intent === null) throw new BadShape('payment_intent not expanded');
    return { event_id: event.id, type: event.type, object_id: dp.id, intent_id: dp.payment_intent.id,
      booking_id: bookingIdOf(dp.payment_intent.metadata), amount_cents: dp.amount, currency: dp.currency, status: dp.status };
  }
  if (event.type === 'account.updated') {
    const acct = await stripeRead.accounts.retrieve(ref.id);
    if (event.account !== acct.id) throw new AccountMismatch('event.account does not match the account');
    // ADR section 4.2: enabled | restricted | pending.
    const status = acct.charges_enabled && acct.payouts_enabled ? 'enabled' : acct.details_submitted ? 'restricted' : 'pending';
    return { event_id: event.id, type: event.type, object_id: acct.id, intent_id: null, booking_id: null,
      amount_cents: null, currency: null, status };
  }
  return intentFields(event, await stripeRead.paymentIntents.retrieve(ref.id));
}

// Calls public.apply_stripe_event as anon. Returns { outcome } or { status, code } for the function to map.
async function callApplyStripeEvent({ db, doFetch }, fields, ts) {
  const signed = { ...fields, ts };
  const body = {
    p_event_id: fields.event_id, p_type: fields.type, p_object_id: fields.object_id, p_intent_id: fields.intent_id,
    p_booking_id: fields.booking_id, p_amount_cents: fields.amount_cents, p_currency: fields.currency,
    p_status: fields.status, p_ts: ts, p_sig: signFields(db.secret, signed),
  };
  let res;
  try {
    res = await doFetch(`${db.url}/rest/v1/rpc/apply_stripe_event`, {
      method: 'POST',
      headers: { apikey: db.key, 'content-type': 'application/json' },   // publishable key only: no Bearer, no secret key (D6)
      body: JSON.stringify(body),
    });
  } catch {
    return { status: 503, code: 'network' };
  }
  let answer = null;
  try { answer = await res.json(); } catch { /* not JSON */ }
  if (res.ok) return RPC_OUTCOMES.has(answer) ? { outcome: answer } : { status: 500, code: 'bad_rpc_answer' };
  const code = typeof answer?.code === 'string' ? answer.code : 'http_' + res.status;
  if (BAD_CALL_CODES.has(code)) return { status: 500, code };
  if (code === NOT_READY_CODE || TRANSIENT_CODE.test(code) || res.status >= 500 || res.status === 429 || res.status === 408) return { status: 503, code };
  return { status: 500, code };
}

// The mode, failing closed (ADR section 6.1, S3). STRIPE_RESTRICTED_KEY must start with exactly rk_live_ or rk_test_; any
// other value (sk_, whsec_, a typo, empty, missing) throws. A test key is allowed everywhere. A live key is allowed only in
// the Production deploy context, so a live key on a preview or branch deploy, or with an unknown context, throws.
// `deployContext` is context.deploy.context from the Netlify Functions context [A: Nell confirms the property name and
// that it is set at run time].
export function stripeMode(restrictedKey, deployContext) {
  if (typeof restrictedKey === 'string' && restrictedKey.startsWith('rk_test_')) return 'test';
  if (typeof restrictedKey === 'string' && restrictedKey.startsWith('rk_live_')) {
    if (deployContext !== 'production') throw new Error('a live Stripe key is allowed only in the Production deploy context');
    return 'live';
  }
  throw new Error('STRIPE_RESTRICTED_KEY must start with rk_live_ or rk_test_');
}

// The default alert sink only logs the kind and a few ids. In the app raiseAlert writes the audit Blobs store (ADR
// section 8.8) and the console shows it. The context never carries a body, a header, a secret, an amount or a PaymentIntent id.
// Not shown here: retry_persistent (a signal that the same event keeps failing) needs state, which this function does not keep.
const defaultRaiseAlert = async (alert) => console.log(JSON.stringify({ alert: alert.kind, ...alert }));

// `allowed`: the route's event types. `restrictedKey`: decides the mode per request through stripeMode (the app passes it);
// `mode` ('live' or 'test') is only a fixed fallback for tests that have no key.
export function makeWebhook({ allowed = PAYMENT_TYPES, route = 'payments', restrictedKey, mode: fixedMode, stripe, webhookSecret,
  stripeRead, db, fetch: doFetch = globalThis.fetch, now = Date.now, log = () => {}, raiseAlert = defaultRaiseAlert }) {
  return async (req, context) => {
    const requestId = randomUUID();
    // Logs carry the event id, type, outcome and a request id. Never the body, the signature header, or a secret.
    const note = (fields) => log({ request_id: requestId, ...fields });
    // An alert that cannot be raised must never change the answer to Stripe.
    const alert = async (kind, extra = {}) => {
      try { await raiseAlert({ kind, route, request_id: requestId, ...extra }); } catch { /* the log line is still written */ }
    };

    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

    const raw = await readCapped(req, MAX_BODY_BYTES);
    if (raw === null) {
      note({ code: 'payload_too_large' });
      await alert('payload_too_large', { code: 'payload_too_large' });
      return json(413, { error: 'payload_too_large' });
    }

    const sigHeader = req.headers.get('stripe-signature') ?? '';
    let event;
    try {
      event = stripe.webhooks.constructEvent(raw, sigHeader, webhookSecret, TOLERANCE_SECONDS);
    } catch {
      note({ code: 'invalid_signature' });
      return json(400, { error: 'invalid_signature' });
    }
    // constructEvent refuses only old timestamps; a future-dated one would stay replayable until it ages out.
    const t = headerTimestamp(sigHeader);
    if (t === null || Math.abs(now() / 1000 - t) > TOLERANCE_SECONDS) {
      note({ code: 'invalid_signature', reason: 'timestamp_out_of_range' });
      return json(400, { error: 'invalid_signature' });
    }

    // Configuration is checked after the signature, so only Stripe can trigger this alert. Fail closed: 500, Stripe retries.
    let mode;
    try {
      if (!DB_SECRET_PATTERN.test(db?.secret ?? '')) throw new Error('STRIPE_DB_SECRET must be 64 lowercase hex characters');
      if (restrictedKey !== undefined) mode = stripeMode(restrictedKey, context?.deploy?.context);
      else if (fixedMode === 'live' || fixedMode === 'test') mode = fixedMode;
      else throw new Error('no Stripe mode configured');
    } catch {
      note({ event_id: event.id, type: event.type, code: 'stripe_config_invalid' });
      await alert('stripe_config_invalid', { event_id: event.id, code: 'stripe_config_invalid' });
      return json(500, { error: 'misconfigured' });
    }

    // A test event reaching the live context (production Connect endpoints can receive both) or the reverse: ignore, no DB.
    if (event.livemode !== (mode === 'live')) {
      note({ event_id: event.id, type: event.type, outcome: 'livemode_mismatch' });
      return json(200, { received: true });
    }

    if (!allowed.has(event.type)) {
      note({ event_id: event.id, type: event.type, outcome: 'ignored' });
      return json(200, { received: true });
    }

    let fields;
    try {
      fields = await retrieveFields(stripeRead, event);
    } catch (e) {
      if (e instanceof AccountMismatch) {
        // The event names one account and the retrieved account is another: 200 plus an alert, never 500 (a retry gives the same answer).
        note({ event_id: event.id, type: event.type, outcome: 'account_mismatch' });
        await alert('account_mismatch', { event_id: event.id, code: 'account_mismatch' });
        return json(200, { received: true });
      }
      if (e instanceof BadShape) {
        note({ event_id: event.id, type: event.type, outcome: 'bad_shape' });
        await alert('db_bad_input', { event_id: event.id, code: 'bad_shape' });
        return json(500, { error: 'internal' });
      }
      if (isMissingObject(e)) {
        // A signed event for an object that does not exist: a config error or a leaked webhook secret. A retry cannot help.
        note({ event_id: event.id, type: event.type, outcome: 'stripe_object_not_found' });
        await alert('stripe_object_not_found', { event_id: event.id, code: 'stripe_object_not_found' });
        return json(200, { received: true });
      }
      const transient = isTransientStripe(e);
      note({ event_id: event.id, type: event.type, outcome: transient ? 'stripe_unavailable' : 'stripe_error' });
      return transient ? json(503, { error: 'retry_later' }) : json(500, { error: 'internal' });
    }

    // No valid metadata.booking_id: not ours. A PaymentIntent (an invoice intent from Stripe Billing fires the same event
    // types) is ignored with a log line and no RPC call. A dispute with no booking is a real problem to look at: alert.
    // Either way 200: a retry cannot add the missing booking (ADR section 8.8).
    if (!fields.object_id.startsWith('acct_') && !fields.booking_id) {
      if (event.type === 'charge.dispute.created') {
        note({ event_id: event.id, type: event.type, outcome: 'dispute_without_booking' });
        await alert('dispute_without_booking', { event_id: event.id, code: 'dispute_without_booking' });
      } else {
        note({ event_id: event.id, type: event.type, outcome: 'ignored_no_booking' });
      }
      return json(200, { received: true });
    }

    const ts = Math.floor(now() / 1000);                 // set after the Stripe GET returned
    if (!validFields({ ...fields, ts })) {
      note({ event_id: event.id, type: event.type, outcome: 'bad_fields' });
      await alert('db_bad_input', { event_id: event.id, booking_id: fields.booking_id ?? undefined, code: 'bad_fields' });
      return json(500, { error: 'internal' });           // our mapping is wrong: Stripe retries while we fix it
    }

    const result = await callApplyStripeEvent({ db, doFetch }, fields, ts);   // the answer waits for the commit
    if (result.outcome) {
      note({ event_id: event.id, type: event.type, outcome: result.outcome });
      if (ALERT_OUTCOMES.has(result.outcome)) {
        const kind = result.outcome === 'needs_cancel' ? 'stripe_hold_unreleased' : result.outcome;
        await alert(kind, { event_id: event.id, booking_id: fields.booking_id ?? undefined, code: result.outcome });
      }
      return json(200, { received: true });
    }
    note({ event_id: event.id, type: event.type, outcome: 'db_error', code: result.code });
    if (result.status === 500) {
      await alert(result.code === DB_SECRET_CODE ? 'db_secret_mismatch' : 'db_bad_input',
        { event_id: event.id, booking_id: fields.booking_id ?? undefined, code: result.code });
    }
    return result.status === 503 ? json(503, { error: 'retry_later' }) : json(500, { error: 'internal' });
  };
}

// Wiring from Netlify env vars (Functions scope). `route` is 'payments' or 'connect'.
// D6: refuses to run if any Supabase secret or service-role variable exists. STRIPE_SECRET_KEY is never read here:
// the webhook code can only read from Stripe (constructEvent is static and needs no API key at all).
export function fromEnv(env, { route = 'payments', StripeClient = Stripe } = {}) {
  for (const name of Object.keys(env)) {
    if (/^SUPABASE_(SECRET|SERVICE_ROLE)/.test(name) && env[name]) throw new Error(`${name} must not be set (D6: no secret key anywhere)`);
  }
  const need = (n) => { if (!env[n]) throw new Error(`${n} is required`); return env[n]; };
  const key = need('SUPABASE_PUBLISHABLE_KEY');
  if (!key.startsWith('sb_publishable_')) throw new Error('SUPABASE_PUBLISHABLE_KEY must be a publishable key');
  if (route !== 'payments' && route !== 'connect') throw new Error(`unknown route ${route}`);
  const restricted = need('STRIPE_RESTRICTED_KEY');
  const dbSecret = need('STRIPE_DB_SECRET');
  if (!DB_SECRET_PATTERN.test(dbSecret)) throw new Error('STRIPE_DB_SECRET must be 64 lowercase hex characters');
  if (!/^rk_(live|test)_/.test(restricted)) throw new Error('STRIPE_RESTRICTED_KEY must start with rk_live_ or rk_test_');
  return {
    allowed: route === 'connect' ? CONNECT_TYPES : PAYMENT_TYPES,
    route,
    restrictedKey: restricted,                                          // the mode is decided per request: stripeMode(key, context.deploy.context)
    stripe: Stripe,                                                     // the static Stripe.webhooks.constructEvent
    webhookSecret: need(route === 'connect' ? 'STRIPE_CONNECT_WEBHOOK_SECRET' : 'STRIPE_WEBHOOK_SECRET'),
    stripeRead: new StripeClient(restricted),                           // read-only restricted key, used for the re-fetch only
    db: { url: need('SUPABASE_URL').replace(/\/+$/, ''), key, secret: dbSecret },
    log: (entry) => console.log(JSON.stringify(entry)),
  };
}

// Built on the first request, so importing this module needs no env vars (tests, build). A configuration error is 500
// misconfigured plus the alert stripe_config_invalid (Stripe retries while we fix it), never a crash.
const lazy = (route) => {
  let h;
  return async (req, context) => {
    try {
      h ??= makeWebhook(fromEnv(process.env, { route }));
    } catch {
      console.log(JSON.stringify({ code: 'stripe_config_invalid', route }));
      await defaultRaiseAlert({ kind: 'stripe_config_invalid', route, code: 'stripe_config_invalid' });
      return json(500, { error: 'misconfigured' });
    }
    return h(req, context);
  };
};
export default lazy('payments');                                        // netlify/functions/stripe-webhook.ts
export const config = { path: '/api/stripe-webhook', method: 'POST' };
export const connect = lazy('connect');                                 // netlify/functions/stripe-webhook-connect.ts
export const connectConfig = { path: '/api/stripe-webhook-connect', method: 'POST' };
