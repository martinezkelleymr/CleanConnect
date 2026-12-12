import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { hashPassword, verifyPassword, takeLogin, LOGIN_MAX, LOGIN_WINDOW_MS, issueSession, readSession, checkCsrf, csrfToken, IDLE_MS, ABSOLUTE_MS } from './01-console-session.mjs';

const SECRET = 'test-session-secret';
const SUB = '11111111-1111-1111-1111-111111111111';
const SESSION = '33333333-3333-3333-3333-333333333333';
const TOKEN = { sub: SUB, session_id: SESSION };                   // what the verified access token says on this request (D14: aal1 is enough, aal is not read)
const AAL2 = { aal2: true };                                       // the D14 restore path: the cookie carries aal and every check needs aal2
const cookieOf = (setCookie) => setCookie.split(';')[0];
const payloadOf = (cookie) => JSON.parse(Buffer.from(cookie.split('=')[1].split('.')[0], 'base64url').toString());
const hmac = (data, secret) => createHmac('sha256', secret).update(data).digest('base64url');
const forge = (payload, secret = SECRET) => {                     // a validly signed cookie with any payload (what a secret leak would allow)
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `__Host-cc_console=${body}.${hmac(body, secret)}`;
};

test('restore path only (D15, no console password today): scrypt hash verifies the right password only', () => {
  const stored = hashPassword('correct horse battery staple');
  assert.ok(stored.startsWith('scrypt$131072$8$1$'));
  assert.equal(stored.split('$').length, 6);
  assert.ok(verifyPassword('correct horse battery staple', stored));
  assert.ok(!verifyPassword('wrong', stored));
  assert.ok(!verifyPassword('correct horse battery staple', 'scrypt$salt$hash'), 'old three-part format is rejected');
  assert.ok(!verifyPassword('x', 'scrypt$1048576$16$4$AAAAAAAAAAAAAAAAAAAAAA==$AA=='), 'out-of-range parameters fail closed');
});

test('D15 login limit: 10 mints per 15 min per user and per IP, then 429 rate_limited; the window slides and each key counts apart', () => {
  const store = new Map();
  for (let i = 0; i < LOGIN_MAX; i++) assert.equal(takeLogin(store, SUB, 'ip-a', 1000 + i).ok, true, String(i));
  const r = takeLogin(store, SUB, 'ip-b', 5000);                   // same user, new IP: the per-user counter is full
  assert.deepEqual([r.ok, r.status, r.code], [false, 429, 'rate_limited']);
  assert.ok(r.retryAfter > 0 && r.retryAfter <= LOGIN_WINDOW_MS / 1000);
  const other = '22222222-2222-2222-2222-222222222222';
  assert.equal(takeLogin(store, other, 'ip-a', 5000).code, 'rate_limited', 'same IP, another user: the per-IP counter is full');
  assert.equal(takeLogin(store, other, 'ip-c', 5000).ok, true, 'another user on another IP is not affected');
  assert.equal(takeLogin(store, SUB, 'ip-a', 1000 + LOGIN_WINDOW_MS + LOGIN_MAX).ok, true, 'the window has passed');
});

test('the cookie has the OWASP attributes and a payload of { sid, sub, session_id, iat, last, exp } (no aal, D14)', () => {
  const set = issueSession(SECRET, TOKEN, 1000);
  for (const attr of ['__Host-cc_console=', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(set.includes(attr), attr);
  assert.ok(!/Domain=/i.test(set), 'the __Host- prefix forbids Domain');
  const p = payloadOf(cookieOf(set));
  assert.deepEqual(Object.keys(p).sort(), ['exp', 'iat', 'last', 'session_id', 'sid', 'sub']);
  assert.equal(p.sub, SUB);
  assert.equal(p.session_id, SESSION);
  assert.equal(p.exp, 1000 + ABSOLUTE_MS);
  assert.match(p.sid, /^[0-9a-f]{32}$/);
});

test('round trip: a matching token is accepted, and each accepted request re-signs with a new last (exp never moves)', () => {
  const cookie = cookieOf(issueSession(SECRET, TOKEN, 1000));
  const r = readSession(cookie, SECRET, TOKEN, 2000);
  assert.equal(r.ok, true);
  const renewed = payloadOf(cookieOf(r.setCookie));
  assert.equal(renewed.last, 2000);
  assert.equal(renewed.exp, 1000 + ABSOLUTE_MS);
  assert.equal(renewed.sid, r.session.sid);
});

test('D14: login works at aal1, whatever the token says about aal, and still refuses a token without UUIDs', () => {
  for (const aal of ['aal1', 'aal2', undefined, 'AAL2', 2]) {
    const r = readSession(cookieOf(issueSession(SECRET, { ...TOKEN, aal }, 1000)), SECRET, { ...TOKEN, aal: 'aal1' }, 2000);
    assert.equal(r.ok, true, String(aal));
  }
  assert.throws(() => issueSession(SECRET, { ...TOKEN, session_id: undefined }), /UUID/);
  assert.throws(() => issueSession(SECRET, { ...TOKEN, sub: 'admin' }), /UUID/);
});

test('a session_id mismatch is rejected and the sid is revoked (the user signed in again: new Supabase session)', () => {
  const cookie = cookieOf(issueSession(SECRET, TOKEN, 1000));
  const sid = payloadOf(cookie).sid;
  const r = readSession(cookie, SECRET, { ...TOKEN, session_id: '44444444-4444-4444-4444-444444444444' }, 2000);
  assert.deepEqual([r.ok, r.reason, r.revoke], [false, 'session_mismatch', sid]);
  for (const session_id of [undefined, '', null]) assert.equal(readSession(cookie, SECRET, { ...TOKEN, session_id }, 2000).reason, 'session_mismatch');
});

test('a sub mismatch is rejected and the sid is revoked', () => {
  const cookie = cookieOf(issueSession(SECRET, TOKEN, 1000));
  const r = readSession(cookie, SECRET, { ...TOKEN, sub: '22222222-2222-2222-2222-222222222222' }, 2000);
  assert.deepEqual([r.ok, r.reason, r.revoke], [false, 'user_mismatch', payloadOf(cookie).sid]);
});

test('D14: an old cookie that still carries aal: "aal2" (minted before D14) is accepted and the field is ignored', () => {
  const old = forge({ sid: 'a'.repeat(32), sub: SUB, session_id: SESSION, aal: 'aal2', iat: 1000, last: 1000, exp: 1000 + ABSOLUTE_MS });
  assert.equal(readSession(old, SECRET, TOKEN, 2000).ok, true);
});

test('restore path ({ aal2: true }): the cookie carries aal, login refuses anything below aal2, and every request needs aal2 on both sides', () => {
  for (const aal of ['aal1', undefined, 'AAL2', 2]) assert.throws(() => issueSession(SECRET, { ...TOKEN, aal }, 1000, AAL2), /aal2/, String(aal));
  const cookie = cookieOf(issueSession(SECRET, { ...TOKEN, aal: 'aal2' }, 1000, AAL2));
  assert.equal(payloadOf(cookie).aal, 'aal2');
  assert.equal(readSession(cookie, SECRET, { ...TOKEN, aal: 'aal2' }, 2000, AAL2).ok, true);
  for (const aal of ['aal1', undefined, 'aal3', null]) {
    const r = readSession(cookie, SECRET, { ...TOKEN, aal }, 2000, AAL2);
    assert.deepEqual([r.ok, r.reason], [false, 'aal_too_low'], String(aal));
    assert.ok(r.revoke);
  }
  // Even a validly signed cookie (a secret leak) whose payload says aal1, or has no aal (minted at aal1), is refused.
  for (const aal of ['aal1', undefined]) {
    const low = readSession(forge({ sid: 'a'.repeat(32), sub: SUB, session_id: SESSION, aal, iat: 1000, last: 1000, exp: 1000 + ABSOLUTE_MS }),
      SECRET, { ...TOKEN, aal: 'aal2' }, 2000, AAL2);
    assert.deepEqual([low.ok, low.reason], [false, 'aal_too_low'], String(aal));
  }
});

test('signature, tampering and rotation: a changed payload, another secret and garbage are all refused', () => {
  const cookie = cookieOf(issueSession(SECRET, TOKEN, 1000));
  assert.equal(readSession(cookie, 'other-secret', TOKEN, 2000).reason, 'bad_signature');   // rotating the secret revokes every session
  const sig = cookie.split('=')[1].split('.')[1];
  const bumped = Buffer.from(JSON.stringify({ ...payloadOf(cookie), exp: 9e15 })).toString('base64url');
  assert.equal(readSession(`__Host-cc_console=${bumped}.${sig}`, SECRET, TOKEN, 2000).reason, 'bad_signature');
  assert.equal(readSession('', SECRET, TOKEN, 2000).reason, 'missing');
  assert.equal(readSession(undefined, SECRET, TOKEN, 2000).reason, 'missing');
  assert.equal(readSession('other=1', SECRET, TOKEN, 2000).reason, 'missing');
  // Validly signed but malformed payloads.
  const base = { sid: 'a'.repeat(32), sub: SUB, session_id: SESSION, iat: 1000, last: 1000, exp: 1000 + ABSOLUTE_MS };
  for (const bad of [{ ...base, sid: 'x' }, { ...base, sub: 'admin' }, { ...base, session_id: undefined }, { ...base, exp: 'soon' }, { ...base, last: undefined }, null, []]) {
    assert.equal(readSession(forge(bad), SECRET, TOKEN, 2000).reason, 'bad_payload', JSON.stringify(bad));
  }
  assert.equal(readSession(`__Host-cc_console=${Buffer.from('not json').toString('base64url')}.${hmac(Buffer.from('not json').toString('base64url'), SECRET)}`,
    SECRET, TOKEN, 2000).reason, 'bad_payload');
});

test('idle (30 min since last) and absolute (8 h since iat, exp never extended) limits expire the session', () => {
  const cookie = cookieOf(issueSession(SECRET, TOKEN, 0));
  assert.equal(readSession(cookie, SECRET, TOKEN, IDLE_MS).ok, true);
  assert.equal(readSession(cookie, SECRET, TOKEN, IDLE_MS + 1).reason, 'idle');
  // Keep it busy: every request renews `last`, but exp stays.
  let current = cookie, now = 0;
  while (now < ABSOLUTE_MS - IDLE_MS / 2) {
    now += IDLE_MS / 2;
    const r = readSession(current, SECRET, TOKEN, now);
    assert.equal(r.ok, true, `at ${now}`);
    current = cookieOf(r.setCookie);
  }
  assert.equal(readSession(current, SECRET, TOKEN, ABSOLUTE_MS + 1).reason, 'expired');
  assert.ok(ABSOLUTE_MS > IDLE_MS);
});

test('CSRF: same Origin, Sec-Fetch-Site same-origin when present, and the session-bound X-Console-CSRF token', () => {
  const sid = 'b'.repeat(32);
  const site = 'https://cc.example';
  const good = { origin: site, 'x-console-csrf': csrfToken(SECRET, sid), 'sec-fetch-site': 'same-origin' };
  const mk = (h, method = 'POST') => new Request(`${site}/api/console/approve`, { method, headers: h });
  assert.ok(checkCsrf(mk(good), site, SECRET, sid));
  assert.ok(checkCsrf(mk({ origin: site, 'x-console-csrf': good['x-console-csrf'] }), site, SECRET, sid), 'Sec-Fetch-Site absent is allowed');
  assert.ok(checkCsrf(mk({ 'x-console-csrf': good['x-console-csrf'] }, 'GET'), site, SECRET, sid), 'GET needs the token but no Origin');
  assert.ok(!checkCsrf(mk({}, 'GET'), site, SECRET, sid), 'GET without the token is rejected (CL-5)');
  assert.ok(!checkCsrf(mk({ 'x-console-csrf': csrfToken(SECRET, 'c'.repeat(32)) }, 'GET'), site, SECRET, sid), 'GET with another session\'s token');
  assert.ok(!checkCsrf(mk({ 'x-console-csrf': good['x-console-csrf'], 'sec-fetch-site': 'cross-site' }, 'GET'), site, SECRET, sid));
  assert.ok(!checkCsrf(mk({ ...good, origin: 'https://evil.example' }), site, SECRET, sid));
  assert.ok(!checkCsrf(mk({ 'x-console-csrf': good['x-console-csrf'] }), site, SECRET, sid), 'missing Origin is rejected');
  assert.ok(!checkCsrf(mk({ origin: site }), site, SECRET, sid), 'missing token');
  assert.ok(!checkCsrf(mk({ ...good, 'sec-fetch-site': 'cross-site' }), site, SECRET, sid));
  assert.ok(!checkCsrf(mk({ ...good, 'x-console-csrf': csrfToken(SECRET, 'c'.repeat(32)) }), site, SECRET, sid), 'a token for another session');
  assert.ok(!checkCsrf(mk({ ...good, 'x-console-csrf': csrfToken('other', sid) }), site, SECRET, sid));
});
