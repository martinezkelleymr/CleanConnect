// Tests 02-webhook.mjs against ADR 0002. No real Stripe or Supabase calls: Stripe's two clients and fetch are mocks.
// Signature headers come from stripe.webhooks.generateTestHeaderString (offline).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import Stripe from 'stripe';
import { makeWebhook, fromEnv, modeOfKey, canonicalString, signFields, ALLOWED_TYPES, PAYMENT_TYPES, CONNECT_TYPES, MAX_BODY_BYTES, MAX_PAYMENT_CENTS } from './02-webhook.mjs';

// Test-only values, built at run time so no secret-shaped literal is committed.
const WEBHOOK_SECRET = ['whsec', 'unit', 'test', 'only'].join('_');
const DB_SECRET = '0123456789abcdef'.repeat(4);
const URL_ = 'https://proj.supabase.test';
const PUBLISHABLE = 'sb_publishable_test';
const BOOKING = '0b7e6c5a-1d2f-4a3b-8c9d-0e1f2a3b4c5d';

const header = (payload, over = {}) => Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET, ...over });
// The event body is only a pointer: its snapshot values are deliberately wrong, so a test can tell if they leak into the RPC call.
const eventBody = (id, type, objectId, extra = {}) =>
  JSON.stringify({ id, object: 'event', type, livemode: false, data: { object: { id: objectId, amount: 1, metadata: { booking_id: 'event-snapshot-value' } } }, ...extra });
const post = (body, sig) => new Request('https://site.test/api/stripe-webhook', { method: 'POST', body, headers: sig ? { 'stripe-signature': sig } : {} });
const signedPost = (body) => post(body, header(body));

// What Stripe's API says the objects are now (the re-fetch). Deliberately different from the event snapshot above.
const intent = (over = {}) => ({ id: 'pi_3XyZ', amount: 15000, amount_capturable: 15000, amount_received: 0, currency: 'usd',
  status: 'requires_capture', metadata: { booking_id: BOOKING }, ...over });
function makeStripeRead(over = {}) {
  const calls = [];
  const params = [];
  const note = (name, fn) => async (id, p) => { calls.push(`${name}:${id}`); params.push(p); return fn(id); };
  return {
    calls, params,
    paymentIntents: { retrieve: note('pi', over.pi ?? (() => intent())) },
    // One call: the dispute with its PaymentIntent expanded (an object, not an id).
    disputes: { retrieve: note('dp', over.dp ?? ((id) => ({ id, amount: 4000, currency: 'usd', status: 'needs_response', payment_intent: intent() }))) },
    accounts: { retrieve: note('acct', over.acct ?? ((id) => ({ id, charges_enabled: true, payouts_enabled: true, details_submitted: true }))) },
  };
}

// A fake apply_stripe_event: it plays PostgREST + the RPC well enough to check what the function sends:
// the 60 s window, the HMAC over the typed fields, the allow-list, and the ledger (each event id once).
function makeDb({ now = Date.now } = {}) {
  const ledger = new Map();       // event_id -> outcome
  const received = [];            // every call body
  const script = [];              // queued failures: functions returning a Response, or throwing
  const rpc = async (_url, init) => {
    const b = JSON.parse(init.body);
    received.push({ headers: init.headers, body: b });
    if (script.length) return script.shift()();
    const f = { event_id: b.p_event_id, type: b.p_type, object_id: b.p_object_id, intent_id: b.p_intent_id, booking_id: b.p_booking_id,
      amount_cents: b.p_amount_cents, currency: b.p_currency, status: b.p_status, ts: b.p_ts };
    const fail = (code) => new Response(JSON.stringify({ code, message: 'x' }), { status: 400 });
    if (Math.abs(now() / 1000 - b.p_ts) > 60) return fail('CS408');
    const expected = createHmac('sha256', DB_SECRET).update(canonicalString(f)).digest('hex');
    if (b.p_sig !== expected) return fail('CS401');
    if (!ALLOWED_TYPES.has(b.p_type)) return fail('CS422');
    if (ledger.has(b.p_event_id)) return Response.json('duplicate');
    ledger.set(b.p_event_id, 'applied');            // the ledger insert and the change commit together
    return Response.json('applied');
  };
  return { rpc, ledger, received, script };
}

function setup({ stripeRead = makeStripeRead(), db = makeDb(), logs = [], route = 'payments', mode = 'test' } = {}) {
  const fetchCalls = [];
  const doFetch = async (url, init) => { fetchCalls.push(String(url)); return db.rpc(url, init); };
  const hook = makeWebhook({
    allowed: route === 'connect' ? CONNECT_TYPES : PAYMENT_TYPES, mode,
    stripe: Stripe, webhookSecret: WEBHOOK_SECRET, stripeRead,
    db: { url: URL_, key: PUBLISHABLE, secret: DB_SECRET },
    fetch: doFetch, log: (e) => logs.push(e),
  });
  return { hook, stripeRead, db, logs, fetchCalls };
}

const CAPTURABLE = 'payment_intent.amount_capturable_updated';

test('shared test vector: the canonical string and its HMAC (the pgTAP test uses the same two values)', () => {
  const f = { event_id: 'evt_1AbC', type: CAPTURABLE, object_id: 'pi_3XyZ', intent_id: 'pi_3XyZ', booking_id: BOOKING,
    amount_cents: 15000, currency: 'usd', status: 'requires_capture', ts: 1796774400 };
  assert.equal(canonicalString(f),
    `cc-stripe-v1|evt_1AbC|${CAPTURABLE}|pi_3XyZ|pi_3XyZ|${BOOKING}|15000|usd|requires_capture|1796774400`);
  assert.equal(signFields(DB_SECRET, f), 'd11d2d507b88b088c70356dc187eb142088d645503846c79dff51e643b5043f4');
  const acct = { event_id: 'evt_9', type: 'account.updated', object_id: 'acct_1Q', intent_id: null, booking_id: null,
    amount_cents: null, currency: null, status: 'enabled', ts: 1796774400 };
  assert.equal(canonicalString(acct), 'cc-stripe-v1|evt_9|account.updated|acct_1Q|||||enabled|1796774400');   // nulls are empty strings
  assert.equal(signFields(DB_SECRET, acct), 'af3072c9e4146b6df42491973b004ab9adfe7ff41acd74b7874af4b899f745d5');
});

test('happy path: verify, allow-list, re-fetch, HMAC-signed RPC; the RPC gets the RETRIEVED values, not the event snapshot', async () => {
  const t = setup();
  const res = await t.hook(signedPost(eventBody('evt_1', CAPTURABLE, 'pi_3XyZ')));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { received: true });
  assert.deepEqual(t.stripeRead.calls, ['pi:pi_3XyZ']);
  assert.equal(t.db.received.length, 1);
  const { headers, body } = t.db.received[0];
  assert.equal(body.p_booking_id, BOOKING);             // from Stripe's API, not "event-snapshot-value"
  assert.equal(body.p_amount_cents, 15000);             // integer cents from the retrieved intent (the event said 1)
  assert.equal(body.p_status, 'requires_capture');
  assert.equal(body.p_currency, 'usd');
  assert.ok(Math.abs(Date.now() / 1000 - body.p_ts) < 5);
  assert.equal(t.db.ledger.get('evt_1'), 'applied');
  // D6: the call is anon with the publishable key only. No Bearer token, no secret or service-role key.
  assert.deepEqual(Object.keys(headers).sort(), ['apikey', 'content-type']);
  assert.equal(headers.apikey, PUBLISHABLE);
  assert.deepEqual(t.fetchCalls, [`${URL_}/rest/v1/rpc/apply_stripe_event`]);
});

test('dedupe is the database ledger: the same event twice applies once, and no state lives in the function', async () => {
  const db = makeDb();
  const body = eventBody('evt_2', CAPTURABLE, 'pi_3XyZ');
  const first = setup({ db });
  assert.equal((await first.hook(signedPost(body))).status, 200);
  // "Cold start": a brand new handler instance with an empty memory but the same database.
  const second = setup({ db });
  assert.equal((await second.hook(signedPost(body))).status, 200);
  assert.deepEqual([...db.ledger.entries()], [['evt_2', 'applied']]);
  assert.equal(db.received.length, 2);                  // the function did not skip the second call: the RPC answered "duplicate"
  assert.ok(second.logs.some((l) => l.outcome === 'duplicate'));
});

test('a failed attempt is not "seen": the retry applies the event (nothing is marked before success)', async () => {
  const db = makeDb();
  db.script.push(() => new Response('{"message":"boom"}', { status: 503 }));
  const t = setup({ db });
  const body = eventBody('evt_3', CAPTURABLE, 'pi_3XyZ');
  assert.equal((await t.hook(signedPost(body))).status, 503);       // Stripe will retry
  assert.equal(db.ledger.size, 0);
  assert.equal((await t.hook(signedPost(body))).status, 200);       // the redelivery
  assert.equal(db.ledger.get('evt_3'), 'applied');
});

test('2xx only after the RPC has returned (after commit)', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const db = makeDb();
  const slow = { ...db, rpc: async (u, i) => { await gate; return db.rpc(u, i); } };
  const t = setup({ db: slow });
  let settled = false;
  const pending = t.hook(signedPost(eventBody('evt_4', CAPTURABLE, 'pi_3XyZ'))).then((r) => { settled = true; return r; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false, 'answered before the database call finished');
  release();
  assert.equal((await pending).status, 200);
  assert.equal(db.ledger.get('evt_4'), 'applied');
});

test('signature: missing, wrong secret, modified body, 301 s old or 301 s in the FUTURE -> 400 before any Stripe or database call', async () => {
  const body = eventBody('evt_5', CAPTURABLE, 'pi_3XyZ');
  const stale = header(body, { timestamp: Math.floor(Date.now() / 1000) - 301 });
  const future = header(body, { timestamp: Math.floor(Date.now() / 1000) + 301 });   // validly signed; stripe-node itself lets it pass
  assert.doesNotThrow(() => Stripe.webhooks.constructEvent(body, future, WEBHOOK_SECRET, 300), 'stripe-node accepts a future timestamp, so the function must check it');
  const cases = {
    'no header': post(body, null),
    'wrong secret': post(body, header(body, { secret: ['whsec', 'other'].join('_') })),
    'modified body': post(body.replace('pi_3XyZ', 'pi_other'), header(body)),
    '301 s old': post(body, stale),
    '301 s in the future': post(body, future),
    'garbage header': post(body, 't=1,v1=zz'),
  };
  for (const [name, req] of Object.entries(cases)) {
    const t = setup();
    const res = await t.hook(req);
    assert.equal(res.status, 400, name);
    assert.deepEqual(await res.json(), { error: 'invalid_signature' }, name);
    assert.deepEqual(t.stripeRead.calls, [], name);
    assert.equal(t.fetchCalls.length, 0, name);
  }
  // A signature 299 s old is inside the 300 s tolerance.
  const ok = setup();
  assert.equal((await ok.hook(post(body, header(body, { timestamp: Math.floor(Date.now() / 1000) - 299 })))).status, 200);
  assert.equal((await setup().hook(post(body, header(body, { timestamp: Math.floor(Date.now() / 1000) + 299 })))).status, 200);
});

test('a body over 64 KB -> 413 before any HMAC work, counted from the stream', async () => {
  let verifyCalls = 0;
  const spy = { webhooks: { constructEvent: (...a) => { verifyCalls++; return Stripe.webhooks.constructEvent(...a); } } };
  const t = setup();
  const hook = makeWebhook({ stripe: spy, webhookSecret: WEBHOOK_SECRET, stripeRead: t.stripeRead,
    db: { url: URL_, key: PUBLISHABLE, secret: DB_SECRET }, fetch: async () => { throw new Error('no call expected'); } });
  const big = 'x'.repeat(MAX_BODY_BYTES + 1);
  const res = await hook(post(big, header(big)));
  assert.equal(res.status, 413);
  assert.equal(verifyCalls, 0);
  // Exactly the cap is still read (and then fails the signature check only if it is wrong).
  const exact = 'y'.repeat(MAX_BODY_BYTES);
  assert.equal((await hook(post(exact, 't=1,v1=00'))).status, 400);
  assert.equal(verifyCalls, 1);
  // A chunked body with no Content-Length is counted too.
  const chunked = new ReadableStream({ start(c) { for (let i = 0; i < 70; i++) c.enqueue(new Uint8Array(1024)); c.close(); } });
  const res2 = await hook(new Request('https://site.test/api/stripe-webhook', { method: 'POST', body: chunked, duplex: 'half', headers: { 'stripe-signature': 't=1,v1=00' } }));
  assert.equal(res2.status, 413);
  assert.equal(verifyCalls, 1);
});

test('only POST is accepted', async () => {
  const t = setup();
  assert.equal((await t.hook(new Request('https://site.test/api/stripe-webhook', { method: 'GET' }))).status, 405);
});

test('an event type that is not on the allow-list -> 200 and no Stripe or database call', async () => {
  const t = setup();
  const res = await t.hook(signedPost(eventBody('evt_6', 'customer.created', 'cus_1')));
  assert.equal(res.status, 200);
  assert.deepEqual(t.stripeRead.calls, []);
  assert.equal(t.fetchCalls.length, 0);
  assert.ok(t.logs.some((l) => l.outcome === 'ignored'));
});

test('two routes, two allow-lists: a payment type on the Connect route, and account.updated on the payment route, are ignored', async () => {
  assert.deepEqual([...PAYMENT_TYPES].sort(), ['charge.dispute.created', 'payment_intent.amount_capturable_updated',
    'payment_intent.canceled', 'payment_intent.payment_failed', 'payment_intent.succeeded']);
  assert.deepEqual([...CONNECT_TYPES], ['account.updated']);
  assert.equal(ALLOWED_TYPES.size, 6);
  for (const [route, type, id] of [['connect', CAPTURABLE, 'pi_3XyZ'], ['connect', 'charge.dispute.created', 'dp_77'],
    ['payments', 'account.updated', 'acct_1Q']]) {
    const t = setup({ route });
    assert.equal((await t.hook(signedPost(eventBody('evt_6b', type, id, { account: 'acct_1Q' })))).status, 200, `${route} ${type}`);
    assert.deepEqual(t.stripeRead.calls, []);
    assert.equal(t.fetchCalls.length, 0);
  }
  const ok = setup({ route: 'connect' });                       // and the Connect route does handle account.updated
  assert.equal((await ok.hook(signedPost(eventBody('evt_6c', 'account.updated', 'acct_1Q', { account: 'acct_1Q' })))).status, 200);
  assert.equal(ok.fetchCalls.length, 1);
});

test('livemode must match the deploy context: a test event in live, or a live event in test -> 200, logged, no Stripe or database call', async () => {
  for (const [mode, livemode] of [['live', false], ['test', true]]) {
    const t = setup({ mode });
    assert.equal((await t.hook(signedPost(eventBody('evt_6d', CAPTURABLE, 'pi_3XyZ', { livemode })))).status, 200);
    assert.deepEqual(t.stripeRead.calls, []);
    assert.equal(t.fetchCalls.length, 0);
    assert.ok(t.logs.some((l) => l.outcome === 'livemode_mismatch'));
  }
  const match = setup({ mode: 'live' });
  assert.equal((await match.hook(signedPost(eventBody('evt_6e', CAPTURABLE, 'pi_3XyZ', { livemode: true })))).status, 200);
  assert.equal(match.fetchCalls.length, 1);
  // A body with no livemode field is a mismatch in either mode (fail closed).
  const body = JSON.stringify({ id: 'evt_6f', object: 'event', type: CAPTURABLE, data: { object: { id: 'pi_3XyZ' } } });
  const none = setup({ mode: 'test' });
  assert.equal((await none.hook(signedPost(body))).status, 200);
  assert.equal(none.fetchCalls.length, 0);
});

test('database errors: bad signature, stale call, bad input -> 500 (Stripe retries); transient and network errors -> 503', async () => {
  const pg = (code, status = 400) => () => new Response(JSON.stringify({ code, message: 'x' }), { status });
  const cases = [
    ['CS401', pg('CS401'), 500], ['CS408', pg('CS408'), 500], ['CS422', pg('CS422'), 500],
    ['CS409 not ready yet (the ledger row rolled back; Stripe must retry)', pg('CS409'), 503],
    ['40001 serialization', pg('40001', 409), 503], ['40P01 deadlock', pg('40P01', 409), 503], ['55P03 lock', pg('55P03'), 503],
    ['57014 cancelled', pg('57014'), 503], ['class 08 connection', pg('08006'), 503], ['class 53 resources', pg('53300'), 503],
    ['gateway 503', () => new Response('<html>', { status: 503 }), 503], ['429 from the gateway', () => new Response('{}', { status: 429 }), 503],
    ['network error', () => { throw new Error('network'); }, 503],
    ['unknown error code', pg('XX000', 400), 500], ['2xx with an unknown answer', () => Response.json('maybe'), 500],
  ];
  for (const [name, fn, want] of cases) {
    const db = makeDb();
    db.script.push(fn);
    const t = setup({ db });
    const res = await t.hook(signedPost(eventBody('evt_7', CAPTURABLE, 'pi_3XyZ')));
    assert.equal(res.status, want, name);
    assert.equal(db.ledger.size, 0, name);
  }
});

test('Stripe re-fetch errors: 5xx, 429, timeout -> 503 and no RPC; object missing -> 200 with an alert; other -> 500', async () => {
  const err = (props) => () => { throw Object.assign(new Error('stripe'), props); };
  const cases = [
    ['5xx', err({ statusCode: 502, type: 'StripeAPIError' }), 503],
    ['429', err({ statusCode: 429, type: 'StripeRateLimitError' }), 503],
    ['connection error', err({ type: 'StripeConnectionError' }), 503],
    ['not found', err({ statusCode: 404, code: 'resource_missing', type: 'StripeInvalidRequestError' }), 200],
    ['bad key', err({ statusCode: 401, type: 'StripeAuthenticationError' }), 500],
  ];
  for (const [name, pi, want] of cases) {
    const t = setup({ stripeRead: makeStripeRead({ pi }) });
    const res = await t.hook(signedPost(eventBody('evt_8', CAPTURABLE, 'pi_3XyZ')));
    assert.equal(res.status, want, name);
    assert.equal(t.fetchCalls.length, 0, name);
    if (name === 'not found') assert.ok(t.logs.some((l) => l.outcome === 'stripe_object_not_found' && l.alert));
  }
});

test('a PaymentIntent with no booking id is not ours: 200, no RPC (Penny confirms this rule)', async () => {
  const t = setup({ stripeRead: makeStripeRead({ pi: () => intent({ metadata: {} }) }) });
  assert.equal((await t.hook(signedPost(eventBody('evt_10', CAPTURABLE, 'pi_3XyZ')))).status, 200);
  assert.equal(t.fetchCalls.length, 0);
  assert.ok(t.logs.some((l) => l.outcome === 'no_booking_metadata'));
});

test('fields that fail the format checks never reach the database (500: our mapping is wrong)', async () => {
  const bad = [intent({ metadata: { booking_id: 'not-a-uuid' } }), intent({ currency: 'USD' }), intent({ currency: 'us' }),
    intent({ status: 'req|uires' }), intent({ amount_capturable: 12.5 }), intent({ amount_capturable: 0 }),
    intent({ amount_capturable: -1 }), intent({ amount_capturable: MAX_PAYMENT_CENTS + 1 }), intent({ id: 'pi_a|b' })];
  for (const pi of bad) {
    const t = setup({ stripeRead: makeStripeRead({ pi: () => pi }) });
    assert.equal((await t.hook(signedPost(eventBody('evt_11', CAPTURABLE, 'pi_3XyZ')))).status, 500, JSON.stringify(pi));
    assert.equal(t.fetchCalls.length, 0);
  }
  // The cap itself is allowed (1 <= amount <= 500000).
  for (const amount_capturable of [1, MAX_PAYMENT_CENTS]) {
    const t = setup({ stripeRead: makeStripeRead({ pi: () => intent({ amount_capturable }) }) });
    assert.equal((await t.hook(signedPost(eventBody('evt_11b', CAPTURABLE, 'pi_3XyZ')))).status, 200, String(amount_capturable));
  }
});

test('a well-formed non-usd currency is sent to the database, which records rejected_mismatch: answered 200 with an alert (not CS422)', async () => {
  const db = makeDb();
  db.script.push(() => Response.json('rejected_mismatch'));
  const t = setup({ db, stripeRead: makeStripeRead({ pi: () => intent({ currency: 'eur' }) }) });
  assert.equal((await t.hook(signedPost(eventBody('evt_11c', CAPTURABLE, 'pi_3XyZ')))).status, 200);
  assert.equal(db.received[0].body.p_currency, 'eur');
  assert.ok(t.logs.some((l) => l.outcome === 'rejected_mismatch' && l.alert === true));
});

test('the retrieved STATUS decides which Stripe amount is signed (ADR section 4.1), whatever the event type says', async () => {
  const cases = [
    ['requires_capture', { amount_capturable: 15000, amount_received: 0, amount: 20000 }, 15000],
    ['succeeded', { amount_capturable: 0, amount_received: 9000, amount: 15000 }, 9000],       // a partial capture: the amount received
    ['requires_payment_method', { amount_capturable: 0, amount_received: 0, amount: 15000 }, 15000],   // what payment_failed leaves
    ['canceled', { amount_capturable: 0, amount_received: 0, amount: 15000 }, 15000],
  ];
  for (const [status, amounts, want] of cases) {
    const t = setup({ stripeRead: makeStripeRead({ pi: () => intent({ status, ...amounts }) }) });
    // The event type is deliberately the same for all of them: only the retrieved status matters.
    assert.equal((await t.hook(signedPost(eventBody('evt_11d', 'payment_intent.succeeded', 'pi_3XyZ')))).status, 200, status);
    assert.deepEqual([t.db.received[0].body.p_status, t.db.received[0].body.p_amount_cents], [status, want], status);
  }
});

test('a dispute is fetched in ONE call with expand[]=payment_intent, which carries the booking id', async () => {
  const t = setup();
  assert.equal((await t.hook(signedPost(eventBody('evt_12', 'charge.dispute.created', 'dp_77')))).status, 200);
  assert.deepEqual(t.stripeRead.calls, ['dp:dp_77']);
  assert.deepEqual(t.stripeRead.params[0], { expand: ['payment_intent'] });
  const { body } = t.db.received[0];
  assert.deepEqual([body.p_object_id, body.p_intent_id, body.p_booking_id, body.p_amount_cents, body.p_status],
    ['dp_77', 'pi_3XyZ', BOOKING, 4000, 'needs_response']);
  // If the PaymentIntent did not come back expanded, our mapping is wrong: 500, nothing written.
  const flat = setup({ stripeRead: makeStripeRead({ dp: (id) => ({ id, amount: 4000, currency: 'usd', status: 'needs_response', payment_intent: 'pi_3XyZ' }) }) });
  assert.equal((await flat.hook(signedPost(eventBody('evt_12b', 'charge.dispute.created', 'dp_77')))).status, 500);
  assert.equal(flat.fetchCalls.length, 0);
});

test('account.updated (Connect route): no booking or amount; the status word is enabled, restricted or pending', async () => {
  const words = [[{ charges_enabled: true, payouts_enabled: true, details_submitted: true }, 'enabled'],
    [{ charges_enabled: true, payouts_enabled: false, details_submitted: true }, 'restricted'],
    [{ charges_enabled: false, payouts_enabled: false, details_submitted: true }, 'restricted'],
    [{ charges_enabled: false, payouts_enabled: false, details_submitted: false }, 'pending']];
  for (const [flags, word] of words) {
    const t = setup({ route: 'connect', stripeRead: makeStripeRead({ acct: (id) => ({ id, ...flags }) }) });
    assert.equal((await t.hook(signedPost(eventBody('evt_13', 'account.updated', 'acct_1Q', { account: 'acct_1Q' })))).status, 200, word);
    const { body } = t.db.received[0];
    assert.deepEqual([body.p_object_id, body.p_intent_id, body.p_booking_id, body.p_amount_cents, body.p_currency, body.p_status],
      ['acct_1Q', null, null, null, null, word], word);
  }
});

test('account.updated whose event.account is not the account object -> 500 (refused), no database call', async () => {
  const t = setup({ route: 'connect' });
  assert.equal((await t.hook(signedPost(eventBody('evt_13b', 'account.updated', 'acct_1Q', { account: 'acct_OTHER' })))).status, 500);
  assert.equal(t.fetchCalls.length, 0);
  assert.ok(t.logs.some((l) => l.outcome === 'bad_shape' && l.alert));
});

test('a mismatch the database recorded is answered 200 and raises an alert (a retry could never match)', async () => {
  for (const outcome of ['rejected_mismatch', 'rejected_not_found', 'needs_cancel']) {
    const db = makeDb();
    db.script.push(() => Response.json(outcome));
    const t = setup({ db });
    assert.equal((await t.hook(signedPost(eventBody('evt_14', CAPTURABLE, 'pi_3XyZ')))).status, 200, outcome);
    assert.ok(t.logs.some((l) => l.outcome === outcome && l.alert === true), outcome);
  }
});

test('an altered field under the original signature is refused by the database (the HMAC covers every field)', async () => {
  const db = makeDb();
  const t = setup({ db });
  await t.hook(signedPost(eventBody('evt_15', CAPTURABLE, 'pi_3XyZ')));
  const sent = db.received[0].body;
  const replay = (patch) => db.rpc('x', { headers: {}, body: JSON.stringify({ ...sent, ...patch }) });
  for (const patch of [{ p_amount_cents: 1 }, { p_booking_id: '11111111-1111-1111-1111-111111111111' }, { p_status: 'succeeded' }, { p_event_id: 'evt_other' }]) {
    const r = await replay(patch);
    assert.equal((await r.json()).code, 'CS401', JSON.stringify(patch));
  }
});

test('logs hold the event id, type, outcome and a request id, and never the body, the signature header or a secret', async () => {
  const t = setup();
  const body = eventBody('evt_16', CAPTURABLE, 'pi_3XyZ');
  const sig = header(body);
  await t.hook(post(body, sig));
  await t.hook(post(body, 't=1,v1=00'));                 // a failure path too
  const text = JSON.stringify(t.logs);
  for (const secret of [WEBHOOK_SECRET, DB_SECRET, sig, PUBLISHABLE, 'event-snapshot-value', BOOKING]) assert.ok(!text.includes(secret), secret);
  assert.ok(t.logs.every((l) => typeof l.request_id === 'string'));
  assert.ok(t.logs.some((l) => l.event_id === 'evt_16' && l.outcome === 'applied'));
});

test('D6 and wiring: fromEnv refuses a Supabase secret or service-role variable, and a key that is not publishable', () => {
  const base = { SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_CONNECT_WEBHOOK_SECRET: ['whsec', 'connect', 'only'].join('_'), STRIPE_RESTRICTED_KEY: ['rk', 'test', 'placeholder'].join('_'),
    STRIPE_DB_SECRET: DB_SECRET };
  const wired = fromEnv(base);
  assert.equal(wired.db.url, URL_);
  assert.equal(wired.stripe, Stripe);                     // verification needs no API key
  assert.throws(() => fromEnv({ ...base, ['SUPABASE_' + 'SECRET_KEY']: 'x' }), /D6/);
  assert.throws(() => fromEnv({ ...base, ['SUPABASE_SERVICE' + '_ROLE_KEY']: 'x' }), /D6/);
  assert.throws(() => fromEnv({ ...base, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_x' }), /publishable/);
  assert.throws(() => fromEnv({ ...base, STRIPE_DB_SECRET: '' }), /STRIPE_DB_SECRET/);
});

test('each route reads its own secret and allow-list; Stripe is read with STRIPE_RESTRICTED_KEY only, never STRIPE_SECRET_KEY', () => {
  const restricted = ['rk', 'test', 'placeholder'].join('_');
  const base = { SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE, STRIPE_RESTRICTED_KEY: restricted, STRIPE_DB_SECRET: DB_SECRET,
    STRIPE_SECRET_KEY: ['sk', 'test', 'must', 'not', 'be', 'used'].join('_') };
  const keys = [];
  class Recording { constructor(key) { keys.push(key); } }
  const pay = fromEnv({ ...base, STRIPE_WEBHOOK_SECRET: 'payments-secret' }, { route: 'payments', StripeClient: Recording });
  assert.equal(pay.webhookSecret, 'payments-secret');
  assert.equal(pay.allowed, PAYMENT_TYPES);
  const con = fromEnv({ ...base, STRIPE_CONNECT_WEBHOOK_SECRET: 'connect-secret' }, { route: 'connect', StripeClient: Recording });
  assert.equal(con.webhookSecret, 'connect-secret');
  assert.equal(con.allowed, CONNECT_TYPES);
  assert.deepEqual(keys, [restricted, restricted]);          // the only API key the webhook code ever constructs a client with
  assert.throws(() => fromEnv({ ...base, STRIPE_WEBHOOK_SECRET: 'x' }, { route: 'connect', StripeClient: Recording }), /STRIPE_CONNECT_WEBHOOK_SECRET/);
  assert.throws(() => fromEnv({ ...base, STRIPE_WEBHOOK_SECRET: 'x' }, { route: 'other', StripeClient: Recording }), /unknown route/);
});

test('the mode comes from the restricted key prefix and fails closed on anything else', () => {
  assert.equal(modeOfKey(['rk', 'live', 'abc'].join('_')), 'live');
  assert.equal(modeOfKey(['rk', 'test', 'abc'].join('_')), 'test');
  for (const bad of [['sk', 'live', 'abc'].join('_'), '', undefined, null, 'rk_prod_abc', ' rk_live_abc']) {
    assert.throws(() => modeOfKey(bad), /rk_live_ or rk_test_/, String(bad));
  }
});
