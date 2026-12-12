// Example 1: Agent Console session cookie, login rate limit, CSRF (docs/04 section 3.2, docs/06 sections 11, 12, 16).
// OWASP Session Management (Secure, HttpOnly,
// SameSite=Strict, __Host- prefix, idle + absolute timeouts), CSRF (Origin + Sec-Fetch-Site + a session-bound token).
//
// There is NO console password since D15 (2026-12-12): login mints the cookie with no password and reads no body, once the kill switch,
// getUser() (aal1 is enough) and the fresh super_admin role pass. D14 removed the TOTP/aal2 amendment of D10.3. The signed payload is
//   { sid, sub, session_id, iat, last, exp }       (no aal field since D14)
// sub and session_id come from the verified access token at login (aal1 is enough).
// On EVERY request the caller passes what the current token says (from getUser()/the verified claims) and the cookie must match:
//   - sub must equal the user id,
//   - session_id must equal the token's session_id (a new Supabase sign-in is a new session: the old cookie dies).
// A mismatch returns { ok: false, reason, revoke: sid }: the caller adds sid to the revoked list, clears the cookie and answers
// 401 console_session_required. Neither the cookie alone nor the Supabase session alone reaches Approve.
//
// LOGIN LIMIT (D15): takeLogin() allows 10 cookie mints per 15 min per verified user and per hashed IP, else 429 rate_limited
// (audited login_rate_limited). It replaces the password-failure counters, which had no failure left to count.
//
// RESTORE PATHS (before GITHUB_TOKEN is set or payments go live, RG8; each needs a new lead decision entry):
//  - Console password (D15 "Restoring the console password"): hashPassword/verifyPassword below are the scrypt design to restore, with the
//    5-failures-per-15-min lockout and 403 invalid_password. They are unused by login today.
//  - TOTP (D14 "Turning TOTP back on later", step b; only after the lead records a new decision): pass { aal2: true } to
// issueSession and readSession. The payload then also carries aal: "aal2", login refuses a token below aal2, and every request needs
// the cookie's and the token's aal to be aal2 (reason aal_too_low). Step c: rotate CONSOLE_COOKIE_SECRET after that deploy so no
// cookie minted at aal1 survives. The real code has no such flag: restoring it is supabase-auth-engineer's change.
import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';

const SCRYPT = { N: 2 ** 17, r: 8, p: 1 };
export const IDLE_MS = 30 * 60_000, ABSOLUTE_MS = 8 * 60 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COOKIE = '__Host-cc_console';

// RESTORE PATH ONLY (D15): not used by login today. Run once offline; the result would be CONSOLE_PASSWORD_HASH (Netlify env var, secret).
// Format (same as netlify/functions/_lib/console/cookie.ts): scrypt$N$r$p$salt$hash (salt and hash in base64).
const MAX_SCRYPT_MEM = 256 * 1024 * 1024; // CL-17: never give scrypt more than 256 MiB, whatever the env hash says
export function hashPassword(password, salt = randomBytes(16), params = SCRYPT) {
  const key = scryptSync(password, salt, 32, { N: params.N, r: params.r, p: params.p, maxmem: MAX_SCRYPT_MEM });
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
// Fails closed: a malformed hash or out-of-range parameters return false, so a bad env value cannot exhaust memory.
export function verifyPassword(password, stored) {
  if (typeof password !== 'string' || password.length === 0 || password.length > 1024 || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const isPow2 = Number.isSafeInteger(N) && N > 1 && (N & (N - 1)) === 0;
  if (!isPow2 || N < 2 ** 14 || N > 2 ** 20 || !Number.isSafeInteger(r) || r < 8 || r > 16
      || !Number.isSafeInteger(p) || p < 1 || p > 4) return false;
  if (128 * N * r >= MAX_SCRYPT_MEM) return false;
  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const expected = Buffer.from(parts[5] ?? '', 'base64');
  if (salt.length < 16 || expected.length !== 32) return false;
  const actual = scryptSync(password, salt, 32, { N, r, p, maxmem: MAX_SCRYPT_MEM });
  return timingSafeEqual(actual, expected);
}

// Login limit (D15): 10 cookie mints per 15 min per verified user AND per hashed IP. `store` is a Map standing in for the Blobs
// `rate-limits` store (strong consistency). Returns { ok: true } or { ok: false, status: 429, code: 'rate_limited', retryAfter }.
export const LOGIN_MAX = 10, LOGIN_WINDOW_MS = 15 * 60_000;
export function takeLogin(store, userId, ipHash, now = Date.now()) {
  const keys = [`login:user:${userId}`, `login:ip:${ipHash}`];
  const live = keys.map((k) => (store.get(k) ?? []).filter((t) => now - t < LOGIN_WINDOW_MS));
  const full = live.findIndex((l) => l.length >= LOGIN_MAX);
  if (full >= 0) {
    keys.forEach((k, i) => store.set(k, live[i]));
    return { ok: false, status: 429, code: 'rate_limited', retryAfter: Math.max(1, Math.ceil((live[full][0] + LOGIN_WINDOW_MS - now) / 1000)) };
  }
  keys.forEach((k, i) => store.set(k, [...live[i], now]));
  return { ok: true };
}

const sign = (data, secret) => createHmac('sha256', secret).update(data).digest('base64url');
const sameString = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
const setCookie = (payload, secret, now) => {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  // Max-Age only trims the browser's copy to the absolute limit; the server checks idle and exp itself.
  const maxAge = Math.max(0, Math.floor((payload.exp - now) / 1000));
  return `${COOKIE}=${body}.${sign(body, secret)}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
};

// Called by login (no password since D15), on a request that already passed the whole Supabase guard.
// `token` is what the verified access token says: { sub, session_id } (and aal, read only when opts.aal2).
export function issueSession(secret, token, now = Date.now(), opts = {}) {
  if (opts.aal2 && token?.aal !== 'aal2') throw new Error('console login needs an aal2 session');
  if (!UUID.test(token?.sub ?? '') || !UUID.test(token.session_id ?? '')) throw new Error('sub and session_id must be UUIDs');
  return setCookie({ sid: randomBytes(16).toString('hex'), sub: token.sub, session_id: token.session_id, ...(opts.aal2 ? { aal: 'aal2' } : {}),
    iat: now, last: now, exp: now + ABSOLUTE_MS }, secret, now);
}

// Returns { ok: true, session, setCookie } (setCookie re-signs with a new `last`; exp never moves) or { ok: false, reason, revoke? }.
export function readSession(cookieHeader, secret, token, now = Date.now(), opts = {}) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)\\.([\\w-]+)`).exec(cookieHeader ?? '');
  if (!m) return { ok: false, reason: 'missing' };
  if (!sameString(sign(m[1], secret), m[2])) return { ok: false, reason: 'bad_signature' };
  let s;
  try { s = JSON.parse(Buffer.from(m[1], 'base64url').toString()); } catch { return { ok: false, reason: 'bad_payload' }; }
  const num = (v) => Number.isFinite(v);
  if (typeof s?.sid !== 'string' || !/^[0-9a-f]{32}$/.test(s.sid) || !UUID.test(s.sub ?? '') || !UUID.test(s.session_id ?? '')
      || !num(s.iat) || !num(s.last) || !num(s.exp)) return { ok: false, reason: 'bad_payload' };
  if (now > s.exp || now - s.iat > ABSOLUTE_MS) return { ok: false, reason: 'expired' };
  if (now - s.last > IDLE_MS) return { ok: false, reason: 'idle' };
  // Binding. Any mismatch revokes this sid: the cookie is useless from here on.
  if (opts.aal2 && (s.aal !== 'aal2' || token?.aal !== 'aal2')) return { ok: false, reason: 'aal_too_low', revoke: s.sid };
  if (!sameString(s.sub, token.sub ?? '')) return { ok: false, reason: 'user_mismatch', revoke: s.sid };
  if (!sameString(s.session_id, token.session_id ?? '')) return { ok: false, reason: 'session_mismatch', revoke: s.sid };
  return { ok: true, session: s, setCookie: setCookie({ ...s, last: now }, secret, now) };
}

// CSRF token bound to the session, returned by login and kept in page memory only (never in storage).
export const csrfToken = (secret, sid) => sign(`csrf.${sid}`, secret);

// Every console request after login, GET included (CL-5, W2-2c): X-Console-CSRF must equal the token for this sid, and
// Sec-Fetch-Site must be same-origin when present. On POST (any non-GET/HEAD method) Origin must also equal the site
// (reject if missing); browsers send no Origin on a same-origin GET, so it is not required there.
export function checkCsrf(req, siteOrigin, secret, sid) {
  const header = req.headers.get('x-console-csrf');
  if (header === null || !sameString(header, csrfToken(secret, sid))) return false;
  if ((req.headers.get('sec-fetch-site') ?? 'same-origin') !== 'same-origin') return false;
  return ['GET', 'HEAD'].includes(req.method) || req.headers.get('origin') === siteOrigin;
}
