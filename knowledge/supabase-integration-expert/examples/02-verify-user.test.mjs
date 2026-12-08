// Runs 02-verify-user.mjs against a local mock of the Supabase Auth and REST endpoints.
// The mock plays RLS: the PATCH only changes rows owned by the user the Bearer token belongs to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const USERS = {
  'token-a': { id: '11111111-1111-1111-1111-111111111111', email: 'a@example.test' },
  'token-b': { id: '22222222-2222-2222-2222-222222222222', email: 'b@example.test' },
};
const BOOKING = '99999999-9999-9999-9999-999999999999';   // owned by A, status requested
const PUBLISHABLE = 'sb_publishable_test';
const calls = [];
const server = http.createServer((req, res) => {
  const bearer = req.headers.authorization?.replace(/^Bearer /, '');
  calls.push({ method: req.method, url: req.url, apikey: req.headers.apikey, bearer });
  const user = USERS[bearer];
  if (req.url === '/auth/v1/user') {
    res.writeHead(user ? 200 : 403, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(user ?? { code: 403, error_code: 'bad_jwt' }));
  }
  if (req.url.startsWith('/rest/v1/bookings')) {
    if (!user || req.headers.apikey !== PUBLISHABLE) { res.writeHead(401).end('{}'); return; }
    // RLS: a row the user does not own is invisible, so the PATCH matches nothing: 200 with [].
    const visible = user.id === USERS['token-a'].id && req.url.includes(`id=eq.${BOOKING}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(visible ? [{ id: BOOKING, status: 'cancelled', customer_id: user.id, price_cents: 17500 }] : []));
  }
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
test('cancels the caller\'s own booking and returns only safe fields', async () => {
  calls.length = 0;
  const res = await post('token-a', { bookingId: BOOKING });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { id: BOOKING, status: 'cancelled' });
  const write = calls.find((c) => c.method === 'PATCH');
  assert.equal(write.bearer, 'token-a', 'the write carries the caller\'s own token');
});
test('an RLS-blocked write (200 with []) becomes 404', async () => {
  const res = await post('token-b', { bookingId: BOOKING });   // valid session, but not B's booking
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'not found' });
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
