// Runs 02-verify-user.mjs against a local mock of the Supabase Auth and REST endpoints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const USER = { id: '11111111-1111-1111-1111-111111111111', email: 'a@example.test' };
const BOOKING = '99999999-9999-9999-9999-999999999999';
const calls = [];
const server = http.createServer((req, res) => {
  calls.push({ method: req.method, url: req.url, apikey: req.headers.apikey });
  if (req.url === '/auth/v1/user') {
    const ok = req.headers.authorization === 'Bearer good-token';
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(ok ? USER : { msg: 'invalid JWT' }));
  }
  if (req.url.startsWith('/rest/v1/bookings')) {
    const mine = req.url.includes(`customer_id=eq.${USER.id}`) && req.url.includes(`id=eq.${BOOKING}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(mine ? [{ id: BOOKING, status: 'cancelled', customer_id: USER.id }] : []));
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, r));
process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';
process.env.SUPABASE_SECRET_KEY = 'sb_secret_test';
const { default: handler } = await import('./02-verify-user.mjs');

const post = (token, body) => handler(new Request('http://x/api/bookings/cancel', {
  method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }));

test('rejects a missing token', async () => assert.equal((await post(null, {})).status, 401));
test('rejects an invalid token', async () => assert.equal((await post('forged', { bookingId: BOOKING })).status, 401));
test('rejects a malformed booking id', async () => assert.equal((await post('good-token', { bookingId: "x' or 1=1" })).status, 400));
test('cancels the caller\'s own booking and returns only safe fields', async () => {
  const res = await post('good-token', { bookingId: BOOKING });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { id: BOOKING, status: 'cancelled' });
  const write = calls.find((c) => c.method === 'PATCH');
  assert.equal(write.apikey, 'sb_secret_test');
  assert.match(write.url, new RegExp(`customer_id=eq.${USER.id}`));
});
test('auth check uses the publishable key, not the secret', () => {
  assert.ok(calls.filter((c) => c.url === '/auth/v1/user').every((c) => c.apikey === 'sb_publishable_test'));
});
test.after(() => server.close());
