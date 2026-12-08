// Runs 02-verify-user.mjs against a local mock of the Supabase Auth and REST endpoints.
// The mock plays Postgres: POST /rest/v1/rpc/cancel_booking behaves like public.cancel_booking
// (customer only, status requested or accepted, same not_found for "missing" and "not yours"), and a
// direct write to /rest/v1/bookings is refused with 42501 because authenticated has SELECT only there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const USERS = {
  'token-a': { id: '11111111-1111-1111-1111-111111111111', email: 'a@example.test' },
  'token-b': { id: '22222222-2222-2222-2222-222222222222', email: 'b@example.test' },
  'token-nogrant': { id: '33333333-3333-3333-3333-333333333333', email: 'c@example.test' },   // no execute grant
};
const BOOKING = '99999999-9999-9999-9999-999999999999';   // A's, status requested
const STARTED = '88888888-8888-8888-8888-888888888888';   // A's, status in_progress: too late to cancel
const BROKEN  = '77777777-7777-7777-7777-777777777777';   // the database fails in an unexpected way
const PUBLISHABLE = 'sb_publishable_test';
const calls = [];
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const server = http.createServer(async (req, res) => {
  const bearer = req.headers.authorization?.replace(/^Bearer /, '');
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
  calls.push({ method: req.method, url: req.url, apikey: req.headers.apikey, bearer, body });
  const user = USERS[bearer];
  if (req.url === '/auth/v1/user') return json(res, user ? 200 : 403, user ?? { code: 403, error_code: 'bad_jwt' });
  if (!user || req.headers.apikey !== PUBLISHABLE) return json(res, 401, { message: 'no' });
  if (req.url === '/rest/v1/rpc/cancel_booking' && req.method === 'POST') {
    if (user.id === USERS['token-nogrant'].id) return json(res, 403, { code: '42501', message: 'permission denied for function cancel_booking' });
    const id = body?.p_booking;
    if (id === BROKEN) return json(res, 500, { code: 'XX000', message: 'secret internal detail: relation public.bookings, password=hunter2' });
    if (id === STARTED && user.id === USERS['token-a'].id) return json(res, 400, { code: '55000', message: 'invalid_transition: in_progress -> cancelled' });
    // Not the customer, or no such booking: the same error either way.
    if (id !== BOOKING && id !== STARTED || user.id !== USERS['token-a'].id) return json(res, 400, { code: 'P0002', message: 'not_found' });
    return json(res, 200, 'cancelled');   // the RPC returns the new status as a JSON string
  }
  if (req.url.startsWith('/rest/v1/bookings')) return json(res, 401, { code: '42501', message: 'permission denied for table bookings' });
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, r));
process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE;
delete process.env.SUPABASE_SECRET_KEY;                    // there is no such variable (decision D6)
const { default: handler } = await import('./02-verify-user.mjs');

const post = (token, body) => handler(new Request('http://x/api/bookings/cancel', {
  method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }));

test('rejects a missing token', async () => assert.equal((await post(null, {})).status, 401));
test('rejects an invalid token', async () => assert.equal((await post('forged', { bookingId: BOOKING })).status, 401));
test('rejects a malformed booking id', async () => assert.equal((await post('token-a', { bookingId: "x' or 1=1" })).status, 400));
test('rejects non-POST', async () => assert.equal((await handler(new Request('http://x/', { method: 'GET' }))).status, 405));
test('cancels the caller\'s own booking through the RPC and returns only safe fields', async () => {
  calls.length = 0;
  const res = await post('token-a', { bookingId: BOOKING });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { id: BOOKING, status: 'cancelled' });
  const write = calls.find((c) => c.url === '/rest/v1/rpc/cancel_booking');
  assert.equal(write.method, 'POST');
  assert.equal(write.bearer, 'token-a', 'the write carries the caller\'s own token');
  assert.deepEqual(write.body, { p_booking: BOOKING });
  assert.ok(!calls.some((c) => c.url.startsWith('/rest/v1/bookings')), 'no direct table write: authenticated has SELECT only');
});
test('a booking that is not the caller\'s (or does not exist) is 404', async () => {
  const res = await post('token-b', { bookingId: BOOKING });   // valid session, but not B's booking
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'not found' });
  assert.equal((await post('token-a', { bookingId: '00000000-0000-0000-0000-000000000000' })).status, 404);
});
test('a booking past the cancellable states (55000) is 409', async () => {
  const res = await post('token-a', { bookingId: STARTED });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'booking can no longer be cancelled' });
});
test('a missing execute grant (42501) is 403', async () => {
  assert.equal((await post('token-nogrant', { bookingId: BOOKING })).status, 403);
});
test('an unexpected database error is 502 and its text is never forwarded', async () => {
  const res = await post('token-a', { bookingId: BROKEN });
  assert.equal(res.status, 502);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { error: 'write failed' });
  assert.doesNotMatch(text, /hunter2|relation/);
});
test('a direct table write is refused by the grants (the reason the RPC exists)', async () => {
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?id=eq.${BOOKING}`, {
    method: 'PATCH', headers: { apikey: PUBLISHABLE, authorization: 'Bearer token-a', 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'cancelled' }) });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, '42501');
});
test('every call uses the publishable key and the caller\'s token; no secret key anywhere', () => {
  assert.ok(calls.length > 0);
  for (const c of calls) {
    assert.equal(c.apikey, PUBLISHABLE, c.url);
    assert.ok(c.bearer in USERS || c.bearer === 'forged' || c.bearer === undefined, c.url);
    assert.doesNotMatch(`${c.apikey} ${c.bearer}`, /sb_secret_/);
  }
  assert.equal(process.env.SUPABASE_SECRET_KEY, undefined);
});
test.after(() => server.close());
