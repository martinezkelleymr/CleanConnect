// The D8 console password and the __Host-cc_console session cookie (docs/04 sections 3.1 and 3.2, docs/06 sections
// 11, 12 and 16, secrets-sessions-rate-limits skill). docs/04 still requires it on top of the super_admin aal2 session:
// it gives the admin a 30-minute idle and 8-hour absolute limit that the Supabase Free plan cannot set.
//
// Ported from knowledge/security-expert/examples/01-console-session.mjs (Argus's reference, with tests).
// Differences: TypeScript, async scrypt (does not block the event loop), the hash format from the skill
// (`scrypt$N$r$p$salt$hash`), and the revoked-sid list in the `console-sessions` Blobs store. The HMAC key is the env
// var CONSOLE_COOKIE_SECRET (canonical name in .env.example; docs/04 and docs/06 still call it CONSOLE_SESSION_SECRET).
//
// The cookie payload is { sid, sub, session_id, aal, iat, last, exp }. sub, session_id and aal come from the verified
// access token at login (aal is always aal2). On EVERY request the guard's verified values must match; a mismatch
// returns { ok:false, revoke: sid } so the caller revokes the sid, clears the cookie and answers
// 401 console_session_required. Neither the cookie alone nor the Supabase session alone reaches Approve.

import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { BlobStore } from './common';
import { STRONG, UUID_RE } from './common';

export const COOKIE_NAME = '__Host-cc_console';
export const IDLE_MS = 30 * 60_000;
export const ABSOLUTE_MS = 8 * 60 * 60_000;
export const MIN_SECRET_BYTES = 32;
export const SECRET_ENV = 'CONSOLE_COOKIE_SECRET';

export interface ConsoleSession {
  sid: string;
  sub: string;
  session_id: string;
  aal: 'aal2';
  iat: number;
  last: number;
  exp: number;
}

/** What the verified access token says on this request (from Vera's guard). */
export interface TokenFacts {
  sub: string;
  session_id: string | null;
  aal: string;
}

export type SessionFailure = 'missing' | 'bad_signature' | 'bad_payload' | 'expired' | 'idle' | 'revoked'
  | 'aal_too_low' | 'user_mismatch' | 'session_mismatch';

export type ReadResult =
  | { ok: true; session: ConsoleSession; setCookie: string }
  | { ok: false; reason: SessionFailure; revoke?: string };

/** Throws unless the secret is set and long enough. Never logs or returns it. */
export function requireSecret(secret: string | undefined): string {
  if (!secret || Buffer.byteLength(secret) < MIN_SECRET_BYTES) throw new Error(`${SECRET_ENV} is missing or too short`);
  return secret;
}

// ---------------------------------------------------------------- password (scrypt, constant-time compare)

const scrypt = (pw: string, salt: Buffer, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scryptCb(pw, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))));

const DEFAULT_PARAMS = { N: 2 ** 17, r: 8, p: 1 };
/** CL-17 (Argus): scrypt never gets more than 256 MiB, whatever the env hash says. */
export const MAX_SCRYPT_MEM = 256 * 1024 * 1024;
const needsMem = (N: number, r: number) => 128 * N * r;
const maxmem = (_N: number, _r: number) => MAX_SCRYPT_MEM;

/** Run once offline; store the result in CONSOLE_PASSWORD_HASH (Functions scope, Production only). */
export async function hashPassword(password: string, salt: Buffer = randomBytes(16), params = DEFAULT_PARAMS): Promise<string> {
  const key = await scrypt(password, salt, 32, { ...params, maxmem: maxmem(params.N, params.r) });
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/**
 * Constant-time check of the console password. A malformed hash or out-of-range parameters return false
 * (fail closed). Parameters are bounded so a bad env value cannot exhaust memory.
 */
export async function verifyPassword(password: unknown, stored: string | undefined): Promise<boolean> {
  if (typeof password !== 'string' || password.length === 0 || password.length > 1024 || !stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const isPow2 = Number.isSafeInteger(N) && N > 1 && (N & (N - 1)) === 0;
  if (!isPow2 || N < 2 ** 14 || N > 2 ** 20 || !Number.isSafeInteger(r) || r < 8 || r > 16
      || !Number.isSafeInteger(p) || p < 1 || p > 4) return false;
  if (needsMem(N, r) >= MAX_SCRYPT_MEM) return false; // CL-17: fail closed above the memory cap
  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const expected = Buffer.from(parts[5] ?? '', 'base64');
  if (salt.length < 16 || expected.length !== 32) return false;
  const actual = await scrypt(password, salt, 32, { N, r, p, maxmem: maxmem(N, r) });
  return timingSafeEqual(actual, expected);
}

// ---------------------------------------------------------------- cookie

const sign = (data: string, secret: string) => createHmac('sha256', secret).update(data).digest('base64url');
const sameString = (a: unknown, b: unknown) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

function serialize(s: ConsoleSession, secret: string, now: number): string {
  const body = Buffer.from(JSON.stringify(s)).toString('base64url');
  // Max-Age only trims the browser's copy to the absolute limit; the server checks idle and exp itself.
  const maxAge = Math.max(0, Math.floor((s.exp - now) / 1000));
  return `${COOKIE_NAME}=${body}.${sign(body, secret)}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
}

/** The Set-Cookie value that removes the cookie (logout, mismatch). */
export const clearCookie = () => `${COOKIE_NAME}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;

/** Called by `login` after the full guard (aal2) and the password check. */
export function issueSession(secret: string, token: TokenFacts, now = Date.now()): { session: ConsoleSession; setCookie: string } {
  requireSecret(secret);
  if (token.aal !== 'aal2') throw new Error('console login needs an aal2 session');
  if (!UUID_RE.test(token.sub ?? '') || !UUID_RE.test(token.session_id ?? '')) throw new Error('sub and session_id must be UUIDs');
  const session: ConsoleSession = {
    sid: randomBytes(16).toString('hex'), sub: token.sub, session_id: token.session_id as string, aal: 'aal2',
    iat: now, last: now, exp: now + ABSOLUTE_MS,
  };
  return { session, setCookie: serialize(session, secret, now) };
}

/**
 * Verifies the cookie on a console request (every action except login). On success returns the session and a
 * re-signed cookie with a new `last` (exp never moves). CL-10: the revoked store is required, so no caller can skip
 * the revocation check.
 */
export async function readSession(cookieHeader: string | null | undefined, secret: string, token: TokenFacts,
  opts: { now?: number; revoked: BlobStore }): Promise<ReadResult> {
  requireSecret(secret);
  const now = opts.now ?? Date.now();
  const m = new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([\\w-]+)\\.([\\w-]+)`).exec(cookieHeader ?? '');
  if (!m) return { ok: false, reason: 'missing' };
  if (!sameString(sign(m[1] as string, secret), m[2])) return { ok: false, reason: 'bad_signature' };
  let s: Partial<ConsoleSession>;
  try { s = JSON.parse(Buffer.from(m[1] as string, 'base64url').toString()) as Partial<ConsoleSession>; } catch { return { ok: false, reason: 'bad_payload' }; }
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!s || typeof s.sid !== 'string' || !/^[0-9a-f]{32}$/.test(s.sid) || !UUID_RE.test(s.sub ?? '')
      || !UUID_RE.test(s.session_id ?? '') || !num(s.iat) || !num(s.last) || !num(s.exp)) return { ok: false, reason: 'bad_payload' };
  if (now > s.exp || now - s.iat > ABSOLUTE_MS) return { ok: false, reason: 'expired' };
  if (now - s.last > IDLE_MS) return { ok: false, reason: 'idle' };
  if (s.aal !== 'aal2' || token.aal !== 'aal2') return { ok: false, reason: 'aal_too_low', revoke: s.sid };
  if (!sameString(s.sub, token.sub ?? '')) return { ok: false, reason: 'user_mismatch', revoke: s.sid };
  if (!sameString(s.session_id, token.session_id ?? '')) return { ok: false, reason: 'session_mismatch', revoke: s.sid };
  if (!opts?.revoked) throw new Error('readSession: the revoked store is required');
  if (await isRevoked(opts.revoked, s.sid)) return { ok: false, reason: 'revoked' };
  const session: ConsoleSession = { ...(s as ConsoleSession), last: now };
  return { ok: true, session, setCookie: serialize(session, secret, now) };
}

// ---------------------------------------------------------------- revocation (Blobs `console-sessions`)

export async function revokeSid(store: BlobStore, sid: string, now = Date.now()): Promise<void> {
  if (!/^[0-9a-f]{32}$/.test(sid)) return;
  // Kept until the absolute limit has passed for any cookie with this sid.
  await store.setJSON(`revoked/${sid}`, { revoked_at: new Date(now).toISOString(), purge_after: new Date(now + ABSOLUTE_MS).toISOString() });
}

export async function isRevoked(store: BlobStore, sid: string): Promise<boolean> {
  return (await store.get(`revoked/${sid}`, STRONG)) !== null;
}

// ---------------------------------------------------------------- CSRF

/** Token bound to the session, returned by login and kept in page memory only (never in storage). */
export const csrfToken = (secret: string, sid: string) => sign(`csrf.${sid}`, secret);

/**
 * State-changing console requests: Origin must equal the site (reject if missing), Sec-Fetch-Site must be
 * same-origin when present, and X-Console-CSRF must equal the token for this sid. `sid` null (login) skips the token.
 */
export function checkCsrf(req: Request, siteOrigin: string, secret: string, sid: string | null): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const origin = req.headers.get('origin');
  if (!origin || !siteOrigin || !sameString(origin, siteOrigin)) return false;
  if ((req.headers.get('sec-fetch-site') ?? 'same-origin') !== 'same-origin') return false;
  if (sid === null) return true;
  const header = req.headers.get('x-console-csrf');
  return header !== null && sameString(header, csrfToken(secret, sid));
}

/**
 * W2-2(c) (Argus, 2026-12-10): every console route after login needs X-Console-CSRF, GET included. The token is
 * returned only by the password login and lives in page memory, so a page that never saw the login answer (another
 * tab, an opener, a cross-site request carrying the cookie) cannot use the console.
 * - Every method: `Sec-Fetch-Site`, when present, must be `same-origin`, and X-Console-CSRF must match this sid.
 * - Unsafe methods also need `Origin` equal to the site (browsers omit Origin on a same-origin GET, so GET does not).
 */
export function checkConsoleCsrf(req: Request, siteOrigin: string, secret: string, sid: string): boolean {
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite !== null && fetchSite !== 'same-origin') return false;
  if (!['GET', 'HEAD'].includes(req.method)) {
    const origin = req.headers.get('origin');
    if (!origin || !siteOrigin || !sameString(origin, siteOrigin)) return false;
  }
  const header = req.headers.get('x-console-csrf');
  return header !== null && sameString(header, csrfToken(secret, sid));
}
