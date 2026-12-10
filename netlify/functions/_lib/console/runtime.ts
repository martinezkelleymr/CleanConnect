// The shared console gate for console.ts and agent-chat.ts (docs/04 section 3, docs/03 section 5.2):
//   kill switch (503 disabled) → guard(req, { role: 'super_admin' }) in the CALLING function (getUser, role read
//   fresh, aal2 + totp + verified factor) → console cookie (401 console_session_required) → CSRF (403 csrf_failed)
//   → the action's own rate limits and budgets → validation → work.
//
// The guard itself is called in each top-level function file (tests/unit/function-inventory.test.ts); this module
// only receives its result. From a Caller it keeps three verified facts (user id, session id, aal) and never logs,
// stores or serializes the Caller (it holds the access token and the Supabase client).
//
// Everything with I/O is a dependency, so function tests inject memory stores, a fake guard and loopback mocks.

import { getStore } from '@netlify/blobs';
import type { RoleResult } from '../guard';
import { HttpError, guardError, httpError, retryAfter } from '../http';
import type { CounterStore } from '../ratelimit';
import { blobsCounterStore } from '../ratelimit';
import type { AgentRegistry } from './agents';
import type { AuditInput, AuditWriter } from './audit';
import { createAuditLog, hashIp } from './audit';
import type { BlobStore } from './common';
import { STRONG } from './common';
import type { ConsoleSession, TokenFacts } from './cookie';
import { MIN_SECRET_BYTES, checkConsoleCsrf, clearCookie, readSession, revokeSid } from './cookie';

export type Env = Record<string, string | undefined>;

export type StoreName = 'agent-jobs' | 'proposals' | 'console-sessions' | 'console-flags' | 'audit' | 'budgets';

export interface ConsoleDeps {
  env: Env;
  /** guard(req, { role: 'super_admin' }) from _lib/guard (mode 'user'). Injected only by tests. */
  guard: (req: Request) => Promise<RoleResult>;
  store: (name: StoreName) => BlobStore;
  /** The `rate-limits` store used by _lib/ratelimit.ts. */
  counters: () => CounterStore;
  registry: () => AgentRegistry;
  /** fetch for GitHub and the background trigger. */
  fetch: typeof fetch;
  now: () => number;
  /** Starts the background job (default: a POST to the background function). */
  triggerJob?: (url: string, init: RequestInit) => Promise<void>;
}

/** Netlify Blobs with strong consistency; the slice of the API the console libraries use. */
export const blobsStore = (name: StoreName): BlobStore => getStore({ name, consistency: 'strong' }) as unknown as BlobStore;
export const defaultCounters = (): CounterStore => blobsCounterStore();

export interface Facts extends TokenFacts {
  sub: string;
}

export interface Gate {
  facts: Facts;
  userId: string;
  /** null only on login (no console session yet). */
  session: ConsoleSession | null;
  /** The re-signed cookie (new `last`); every accepted response sets it. */
  setCookie: string | null;
  secret: string;
  siteOrigin: string;
  ipHash: string | null;
  audit: AuditWriter;
  /** The caller's IP, for the login failure counter only. Never stored raw. */
  ip: string | null;
}

/** CONSOLE_COOKIE_SECRET, or null when unset or short (the console is then off). */
/**
 * CL-9 (Argus, lead 2026-12-10): the deploy context comes from the function's `context.deploy.context`, never from a
 * CONTEXT environment variable. Any CONTEXT in the base env is dropped; without a deploy context there is none, so
 * common.ts testOverridesAllowed() is false (fails closed).
 */
export function envWithDeployContext(base: Env, context: unknown): Env {
  const c = (context as { deploy?: { context?: unknown } } | null | undefined)?.deploy?.context;
  const { CONTEXT: _ignored, ...rest } = base;
  return typeof c === 'string' && c ? { ...rest, CONTEXT: c } : rest;
}

export function cookieSecret(env: Env): string | null {
  const s = env.CONSOLE_COOKIE_SECRET;
  return s && Buffer.byteLength(s) >= MIN_SECRET_BYTES ? s : null;
}

/** The site origin for the Origin check (Netlify sets URL). null = misconfigured. */
export function siteOriginOf(env: Env): string | null {
  try {
    const u = new URL(env.URL ?? '');
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * Kill switch, fastest layer last read: CONSOLE_ENABLED must be exactly "true" (unset = off, .env.example), the
 * cookie secret and the site URL must be set, and the Blobs flag `console-flags/enabled` must not be false.
 * A Blobs failure counts as off (fail closed).
 */
export async function assertEnabled(deps: ConsoleDeps): Promise<void> {
  const off = () => httpError(503, 'disabled', retryAfter(60));
  if (deps.env.CONSOLE_ENABLED?.trim() !== 'true' || !cookieSecret(deps.env) || !siteOriginOf(deps.env)) throw off();
  let flag: unknown;
  try {
    flag = await deps.store('console-flags').get('enabled', STRONG);
  } catch {
    throw off();
  }
  if (flag === false || (flag && typeof flag === 'object' && (flag as { enabled?: unknown }).enabled === false)) throw off();
}

const ipOf = (req: Request, context: unknown): string | null => {
  const fromCtx = (context as { ip?: unknown } | null | undefined)?.ip;
  if (typeof fromCtx === 'string' && fromCtx) return fromCtx.slice(0, 64);
  const h = req.headers.get('x-nf-client-connection-ip');
  return h ? h.slice(0, 64) : null;
};

export function auditFor(deps: Pick<ConsoleDeps, 'store' | 'now'>): AuditWriter {
  return createAuditLog(deps.store('audit'), {
    now: deps.now,
    onError: () => console.error('console: audit write failed'), // the code only; never the entry
  });
}

/**
 * Steps after the guard. `result` is the guard's answer for this request. For `login` (opts.login) there is no
 * console session yet: only the Origin and Sec-Fetch-Site part of CSRF applies. Every other action needs the cookie
 * and the X-Console-CSRF header, GET included (W2-2c).
 */
export async function passGate(req: Request, context: unknown, deps: ConsoleDeps, result: RoleResult,
  opts: { login?: boolean } = {}): Promise<Gate> {
  const secret = cookieSecret(deps.env) as string; // assertEnabled ran first
  const siteOrigin = siteOriginOf(deps.env) as string;
  const audit = auditFor(deps);
  const ip = ipOf(req, context);
  const ipHash = hashIp(ip, secret);
  if (!result.ok) {
    if (opts.login && result.code === 'mfa_required') await audit({ event: 'mfa_required', ipHash, code: 'login' });
    throw guardError(result);
  }
  // Keep the three verified facts; drop the Caller (token, client, claims) right here.
  const facts: Facts = { sub: result.caller.userId, session_id: result.caller.sessionId, aal: result.caller.aal };
  const base = { facts, userId: facts.sub, secret, siteOrigin, ipHash, audit, ip };

  if (opts.login) {
    const fetchSite = req.headers.get('sec-fetch-site');
    const origin = req.headers.get('origin');
    if (!origin || origin !== siteOrigin || (fetchSite !== null && fetchSite !== 'same-origin')) throw httpError(403, 'csrf_failed');
    return { ...base, session: null, setCookie: null };
  }

  const sessions = deps.store('console-sessions');
  const read = await readSession(req.headers.get('cookie'), secret, facts, { now: deps.now(), revoked: sessions });
  if (!read.ok) {
    if (read.revoke) {
      await revokeSid(sessions, read.revoke, deps.now());
      await audit({ event: 'session_revoked', userId: facts.sub, ipHash, code: read.reason });
    }
    throw sessionRequired();
  }
  if (!checkConsoleCsrf(req, siteOrigin, secret, read.session.sid)) throw httpError(403, 'csrf_failed');
  return { ...base, session: read.session, setCookie: read.setCookie };
}

/** 401 console_session_required, clearing the cookie. */
export const sessionRequired = () => new HttpError(401, 'console_session_required', {
  'WWW-Authenticate': 'Bearer', 'Set-Cookie': clearCookie(),
});

/** A JSON answer that carries the re-signed console cookie. */
export function reply(gate: Pick<Gate, 'setCookie'> | null, body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  if (gate?.setCookie) headers.append('set-cookie', gate.setCookie);
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}

export type { AuditInput };
