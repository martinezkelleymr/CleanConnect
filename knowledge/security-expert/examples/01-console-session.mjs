// Example 1: Agent Console password gate + stateless signed session cookie.
// OWASP Password Storage (scrypt N=2^17,r=8,p=1), Session Management (Secure, HttpOnly,
// SameSite=Strict, __Host- prefix, idle + absolute timeouts), CSRF (Origin + custom header).
import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';

const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
export const IDLE_MS = 30 * 60_000, ABSOLUTE_MS = 8 * 60 * 60_000;

// Run once offline; store the result in CONSOLE_PASSWORD_HASH (Netlify env var, secret).
export function hashPassword(password, salt = randomBytes(16)) {
  return `scrypt$${salt.toString('base64')}$${scryptSync(password, salt, 32, SCRYPT).toString('base64')}`;
}
export function verifyPassword(password, stored) {
  const [alg, salt, hash] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const actual = scryptSync(password, Buffer.from(salt, 'base64'), 32, SCRYPT);
  return timingSafeEqual(actual, Buffer.from(hash, 'base64'));
}

const sign = (data, secret) => createHmac('sha256', secret).update(data).digest('base64url');
export function issueSession(secret, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ sid: randomBytes(16).toString('hex'), iat: now, seen: now })).toString('base64url');
  return `__Host-cc_console=${payload}.${sign(payload, secret)}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${IDLE_MS / 1000}`;
}
export function readSession(cookieHeader, secret, now = Date.now()) {
  const m = /(?:^|;\s*)__Host-cc_console=([\w-]+)\.([\w-]+)/.exec(cookieHeader ?? '');
  if (!m) return null;
  const expected = Buffer.from(sign(m[1], secret)), given = Buffer.from(m[2]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const s = JSON.parse(Buffer.from(m[1], 'base64url').toString());
  if (now - s.seen > IDLE_MS || now - s.iat > ABSOLUTE_MS) return null;
  return s;
}

// CSRF: state-changing console requests must be same-origin fetches with a custom header.
export function checkCsrf(req, siteOrigin) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const origin = req.headers.get('origin');
  return origin === siteOrigin && req.headers.get('x-console-request') === '1'
    && (req.headers.get('sec-fetch-site') ?? 'same-origin') === 'same-origin';
}
