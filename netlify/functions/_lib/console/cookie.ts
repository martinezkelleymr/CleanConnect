// The __Host-cc_console session cookie and the console CSRF token (docs/04 sections 3.1 and 3.2, docs/06 sections
// 11, 12 and 16, secrets-sessions-rate-limits skill). It sits on top of a super_admin Supabase session at aal1 or
// higher. There is no authenticator step (D14) and no console password (D15); the lead removed both on purpose (see
// docs/decisions.md). `login` mints the cookie for any request that passed the guard, Origin and Sec-Fetch-Site.
// The cookie gives the admin a 30-minute idle and 8-hour absolute limit that the Supabase Free plan cannot set, and
// binds the console to one Supabase session.
//
// Ported from knowledge/security-expert/examples/01-console-session.mjs (Argus's reference, with tests).
// Differences: TypeScript, no password functions, and the revoked-sid list in the `console-sessions` Blobs store.
// The HMAC key is the env var CONSOLE_COOKIE_SECRET (CL-15: the one name in .env.example, docs/04 and docs/06;
// earlier drafts said CONSOLE_SESSION_SECRET).
//
// The cookie payload is { sid, sub, session_id, iat, last, exp }. sub and session_id come from the verified
// access token at login. On EVERY request the guard's verified values must match; a mismatch
// returns { ok:false, revoke: sid } so the caller revokes the sid, clears the cookie and answers
// 401 console_session_required. The cookie alone never reaches Approve: every request also needs the Supabase
// session (getUser) and the role read fresh.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { BlobStore } from './common';
import { STRONG, UUID_RE } from './common';

export const COOKIE_NAME = '__Host-cc_console';
export const IDLE_MS = 30 * 60_000;
export const ABSOLUTE_MS = 8 * 60 * 60_000;
export const MIN_SECRET_BYTES = 32;
export const SECRET_ENV = 'CONSOLE_COOKIE_SECRET';

/**
 * D15-2 tripwire (docs/06 §25, adopted under D15 in docs/decisions.md). The console has no password step (D15), so
 * while this is false every GitHub write (Approve, Revert) and every job start answers 503 github_not_configured,
 * even when GITHUB_TOKEN is set, and the session reports github_configured: false, exactly as with no token. It is a
 * code constant on purpose: setting an env var must not be enough to turn on commits to main without a second factor,
 * and it is never keyed on CONSOLE_PASSWORD_HASH (a hash that is set but not checked would pass). The D15 restore
 * flips it to true in the same change that brings back the password login (which adds `pw: true` to the cookie,
 * required by Approve and Revert), then CONSOLE_COOKIE_SECRET is rotated.
 */
export const CONSOLE_PASSWORD_STEP: boolean = false;

export interface ConsoleSession {
  sid: string;
  sub: string;
  session_id: string;
  iat: number;
  last: number;
  exp: number;
}

/** What the verified access token says on this request (from Vera's guard). */
export interface TokenFacts {
  sub: string;
  session_id: string | null;
}

export type SessionFailure = 'missing' | 'bad_signature' | 'bad_payload' | 'expired' | 'idle' | 'revoked'
  | 'user_mismatch' | 'session_mismatch';

export type ReadResult =
  | { ok: true; session: ConsoleSession; setCookie: string }
  | { ok: false; reason: SessionFailure; revoke?: string };

/** Throws unless the secret is set and long enough. Never logs or returns it. */
export function requireSecret(secret: string | undefined): string {
  if (!secret || Buffer.byteLength(secret) < MIN_SECRET_BYTES) throw new Error(`${SECRET_ENV} is missing or too short`);
  return secret;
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

/** Called by `login` after the full guard and the Origin / Sec-Fetch-Site check. */
export function issueSession(secret: string, token: TokenFacts, now = Date.now()): { session: ConsoleSession; setCookie: string } {
  requireSecret(secret);
  if (!UUID_RE.test(token.sub ?? '') || !UUID_RE.test(token.session_id ?? '')) throw new Error('sub and session_id must be UUIDs');
  const session: ConsoleSession = {
    sid: randomBytes(16).toString('hex'), sub: token.sub, session_id: token.session_id as string,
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
  if (!sameString(s.sub, token.sub ?? '')) return { ok: false, reason: 'user_mismatch', revoke: s.sid };
  if (!sameString(s.session_id, token.session_id ?? '')) return { ok: false, reason: 'session_mismatch', revoke: s.sid };
  if (!opts?.revoked) throw new Error('readSession: the revoked store is required');
  if (await isRevoked(opts.revoked, s.sid)) return { ok: false, reason: 'revoked' };
  // Rebuilt field by field: a cookie signed before the authenticator step was removed may still carry an `aal` field,
  // which must not be written back.
  const session: ConsoleSession = { sid: s.sid, sub: s.sub as string, session_id: s.session_id as string, iat: s.iat, last: now, exp: s.exp };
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
 * Console request check. CL-5 (Argus): with a session (`sid` set) EVERY method needs X-Console-CSRF, GET included
 * (checkConsoleCsrf). Only the login (`sid` null, no token yet) skips the token; it must be a POST with Origin equal
 * to the site and Sec-Fetch-Site same-origin when present.
 */
export function checkCsrf(req: Request, siteOrigin: string, secret: string, sid: string | null): boolean {
  if (sid !== null) return checkConsoleCsrf(req, siteOrigin, secret, sid);
  if (req.method !== 'POST') return false;
  const origin = req.headers.get('origin');
  if (!origin || !siteOrigin || !sameString(origin, siteOrigin)) return false;
  return (req.headers.get('sec-fetch-site') ?? 'same-origin') === 'same-origin';
}

/**
 * W2-2(c) (Argus, 2026-12-10): every console route after login needs X-Console-CSRF, GET included. The token is
 * returned only by the login and lives in page memory, so a request that carries only the cookie (a cross-site
 * request, another tab or an opener that never saw a login answer) cannot use the console. Since the console password
 * was removed, same-origin script that holds the super_admin's Supabase access token can call `login` itself and get
 * its own token: the token stops cookie-only requests, not same-origin script with the Supabase session.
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
