import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, issueSession, readSession, checkCsrf, IDLE_MS, ABSOLUTE_MS } from './01-console-session.mjs';

test('scrypt hash verifies the right password only', () => {
  const stored = hashPassword('correct horse battery staple');
  assert.ok(stored.startsWith('scrypt$'));
  assert.ok(verifyPassword('correct horse battery staple', stored));
  assert.ok(!verifyPassword('wrong', stored));
});
test('cookie has the OWASP attributes and round-trips', () => {
  const setCookie = issueSession('s3cret', 1000);
  for (const attr of ['__Host-', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(setCookie.includes(attr), attr);
  const cookie = setCookie.split(';')[0];
  assert.ok(readSession(cookie, 's3cret', 2000));
  assert.equal(readSession(cookie, 'other-secret', 2000), null, 'rotating the secret revokes sessions');
  const [name, value] = cookie.split('=');
  const tampered = `${name}=${Buffer.from('{"sid":"x","iat":9e15,"seen":9e15}').toString('base64url')}.${value.split('.')[1]}`;
  assert.equal(readSession(tampered, 's3cret', 2000), null, 'tampered payload rejected');
});
test('idle and absolute timeouts expire the session', () => {
  const cookie = issueSession('k', 0).split(';')[0];
  assert.equal(readSession(cookie, 'k', IDLE_MS + 1), null);
  assert.ok(ABSOLUTE_MS > IDLE_MS);
});
test('CSRF check needs same Origin and the custom header', () => {
  const mk = (h) => new Request('https://cc.example/api/console/approve', { method: 'POST', headers: h });
  assert.ok(checkCsrf(mk({ origin: 'https://cc.example', 'x-console-request': '1', 'sec-fetch-site': 'same-origin' }), 'https://cc.example'));
  assert.ok(!checkCsrf(mk({ origin: 'https://evil.example', 'x-console-request': '1' }), 'https://cc.example'));
  assert.ok(!checkCsrf(mk({ origin: 'https://cc.example' }), 'https://cc.example'));
  assert.ok(!checkCsrf(mk({ 'x-console-request': '1' }), 'https://cc.example'), 'missing Origin is rejected');
});
