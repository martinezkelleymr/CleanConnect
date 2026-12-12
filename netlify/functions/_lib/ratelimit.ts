// Blobs counters for the limits that are not Netlify's two code-based rules (docs/06 §9.3, 04 §3.4).
// Owner: netlify-engineer (Nell). Used by the console (Linus), chat, bookings (Penny, Vera) and quote.
//
// How it works
//   - Counters live in the `rate-limits` Blobs store, read with strong consistency (decisions are never cached).
//   - Blobs has no atomic increment, so every write is conditional on the etag it read (create-only when new).
//     A lost race re-reads and retries, up to MAX_ATTEMPTS. If the store fails or keeps losing, the answer is
//     503 retry_later: a rate limit fails closed, it never fails open.
//   - Subjects are the VERIFIED user id (from getUser/getClaims, never from the request body) or a hash of the IP.
//     This module cannot verify anything; the caller passes only verified values.
//   - Window keys are fixed windows aligned to the clock, or the America/New_York calendar day (docs/04 §3.4).
//   - A failure counter can lock: after `limit` failures inside the window it refuses for `lockSeconds`
//     (recordFailure; no rule uses it since the console password was removed, kept for the next failure limit).
//
// Netlify's two code-based rules (/api/agent-chat, /api/console/:action) live in each function's config,
// not here. Their names are documented in the hand-off report.

import { getStore } from '@netlify/blobs';
import { httpError, retryAfter } from './http';

const STORE_NAME = 'rate-limits';
const MAX_ATTEMPTS = 5;
const NY_ZONE = 'America/New_York';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CounterRecord {
  /** Hits (or failures) in this window. */
  count: number;
  /** Epoch milliseconds when this window ends. */
  windowEnd: number;
  /** Epoch milliseconds until which the subject is locked out. 0 = not locked. */
  lockedUntil: number;
}

/** Storage seam. The Blobs store in production, an in-memory map in tests. */
export interface CounterStore {
  /** Strongly consistent read. `etag` is undefined when the key is missing. */
  read(key: string): Promise<{ record: CounterRecord; etag: string | undefined } | null>;
  /**
   * Conditional write. etag undefined means "create only if the key is missing";
   * otherwise the write applies only if the stored etag still matches. false = another write won.
   */
  write(key: string, record: CounterRecord, etag: string | undefined): Promise<boolean>;
}

export type WindowSpec = { kind: 'seconds'; seconds: number } | { kind: 'ny-day' };

export interface LimitRule {
  readonly bucket: string;
  readonly limit: number;
  readonly window: WindowSpec;
  /** Failure counters only: lock the subject this long once `limit` failures are reached. */
  readonly lockSeconds?: number;
}

export interface Decision {
  allowed: boolean;
  count: number;
  limit: number;
  /** Seconds until the answer can change. 0 when allowed. */
  retryAfterSeconds: number;
  /** Epoch milliseconds when the current window ends (a stable id for the window, e.g. to audit once per window). */
  windowEnd: number;
}

/** The named limits from docs/06 §9.3 and docs/03 §4. Change a number here, not at a call site. */
export const RULES = {
  /**
   * Console logins (cookie mints): 10 per 15 min per verified user. There is no console password any more, so this
   * counts every login, not failures; the console front end logs in once per page view and after a session ends.
   */
  consoleLoginUser: { bucket: 'login-user', limit: 10, window: { kind: 'seconds', seconds: 900 } },
  /** Console logins: the same rule per hashed IP. */
  consoleLoginIp: { bucket: 'login-ip', limit: 10, window: { kind: 'seconds', seconds: 900 } },
  /** Chat messages: 30 per hour per user. */
  chatMessage: { bucket: 'chat', limit: 30, window: { kind: 'seconds', seconds: 3600 } },
  /** Background agent jobs: 10 per America/New_York day. */
  agentJob: { bucket: 'agent-job', limit: 10, window: { kind: 'ny-day' } },
  /** Approvals: 5 per America/New_York day (429 approvals_exhausted). */
  approval: { bucket: 'approval', limit: 5, window: { kind: 'ny-day' } },
  /** Booking creation: 10 per hour per user (docs/03 §4). */
  bookingCreate: { bucket: 'booking-create', limit: 10, window: { kind: 'seconds', seconds: 3600 } },
  /** Booking cancellation: 10 per hour per user (docs/03 §4). */
  bookingCancel: { bucket: 'booking-cancel', limit: 10, window: { kind: 'seconds', seconds: 3600 } },
  /** Quote, per hashed IP: 20 per 10 min. */
  quoteBurst: { bucket: 'quote-burst', limit: 20, window: { kind: 'seconds', seconds: 600 } },
  /** Quote, per hashed IP: 200 per America/New_York day. */
  quoteDaily: { bucket: 'quote-day', limit: 200, window: { kind: 'ny-day' } },
} as const satisfies Record<string, LimitRule>;

// ---------- time helpers (America/New_York calendar day) ----------

const nyFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: NY_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The New York calendar date of an instant, as YYYY-MM-DD. */
export function nyDay(epochMs: number): string {
  const parts = nyFormat.formatToParts(new Date(epochMs));
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * The first whole second (epoch ms) at which the New York date changes after `epochMs`.
 * Found by binary search over the monotonic New York date, so DST changes are handled.
 */
export function nextNyMidnight(epochMs: number): number {
  const today = nyDay(epochMs);
  let lo = epochMs;
  let hi = epochMs + 26 * 3_600_000; // a New York day is at most 25 hours long
  while (hi - lo > 1000) {
    const step = Math.max(1000, Math.floor((hi - lo) / 2000) * 1000);
    const mid = lo + step;
    if (nyDay(mid) === today) lo = mid;
    else hi = mid;
  }
  return hi;
}

/**
 * Storage key for a rule and subject. Second-based windows are rolling: they start at the first hit and the
 * record lives under the subject alone, so a lockout survives the window's end. New York day windows are keyed
 * by the date, so they reset at New York midnight.
 */
function keyFor(rule: LimitRule, subject: string, now: number): string {
  if (rule.window.kind === 'seconds') return `${rule.bucket}:${subject}`;
  return `${rule.bucket}:${nyDay(now)}:${subject}`;
}

/** The record to work from: the stored one if its window is still open, else a fresh window that keeps any lock. */
function baseRecord(found: { record: CounterRecord } | null, rule: LimitRule, now: number): CounterRecord {
  if (found !== null && found.record.windowEnd > now) return found.record;
  const windowEnd =
    rule.window.kind === 'seconds' ? now + rule.window.seconds * 1000 : nextNyMidnight(now);
  return { count: 0, windowEnd, lockedUntil: found?.record.lockedUntil ?? 0 };
}

// ---------- subjects ----------

/** Subject for a verified Supabase user id. Rejects anything that is not a UUID (a caller bug). */
export function userSubject(verifiedUserId: string): string {
  if (!UUID_PATTERN.test(verifiedUserId)) {
    throw new TypeError('userSubject: expected a verified user UUID');
  }
  return `u:${verifiedUserId.toLowerCase()}`;
}

/**
 * Subject for an IP address: a truncated SHA-256 of the address. The raw IP never reaches Blobs.
 * Note: an unsalted hash of an IPv4 address can be brute-forced, so these keys are low-sensitivity
 * but not secret. Argus decides whether a salt is wanted.
 */
export async function ipSubject(ip: string): Promise<string> {
  const trimmed = ip.trim();
  if (trimmed === '' || trimmed.length > 64) {
    throw new TypeError('ipSubject: expected an IP address');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(trimmed));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `ip:${hex.slice(0, 32)}`;
}

// ---------- store ----------

function isRecord(value: unknown): value is CounterRecord {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.count === 'number' &&
    Number.isSafeInteger(v.count) &&
    v.count >= 0 &&
    typeof v.windowEnd === 'number' &&
    typeof v.lockedUntil === 'number'
  );
}

/** The production store: Netlify Blobs, `rate-limits`, strong consistency. */
export function blobsCounterStore(storeName: string = STORE_NAME): CounterStore {
  const store = getStore({ name: storeName, consistency: 'strong' });
  return {
    async read(key) {
      const found = await store.getWithMetadata(key, { type: 'json' });
      if (found === null) return null;
      if (!isRecord(found.data)) throw new Error('rate-limit record has an unexpected shape');
      return { record: found.data, etag: found.etag };
    },
    async write(key, record, etag) {
      const result =
        etag === undefined
          ? await store.setJSON(key, record, { onlyIfNew: true })
          : await store.setJSON(key, record, { onlyIfMatch: etag });
      return result.modified;
    },
  };
}

// ---------- operations ----------

function decide(allowed: boolean, record: CounterRecord, rule: LimitRule, now: number): Decision {
  let wait = 0;
  if (!allowed) {
    const untilLock = record.lockedUntil > now ? record.lockedUntil - now : 0;
    const untilWindow = record.windowEnd - now;
    wait = Math.ceil(Math.max(untilLock, untilWindow > 0 ? untilWindow : 0) / 1000);
  }
  return { allowed, count: record.count, limit: rule.limit, retryAfterSeconds: wait, windowEnd: record.windowEnd };
}

type Mode = 'take' | 'failure';

async function update(
  store: CounterStore,
  rule: LimitRule,
  subject: string,
  now: number,
  mode: Mode,
): Promise<Decision> {
  const key = keyFor(rule, subject, now);
  try {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const found = await store.read(key);
      const current = baseRecord(found, rule, now);
      const locked = current.lockedUntil > now;

      if (mode === 'take' && (locked || current.count >= rule.limit)) {
        return decide(false, current, rule, now); // refused: no write
      }

      const next: CounterRecord = {
        count: current.count + 1,
        windowEnd: current.windowEnd,
        lockedUntil: current.lockedUntil,
      };
      if (mode === 'failure' && rule.lockSeconds !== undefined && next.count >= rule.limit) {
        next.lockedUntil = Math.max(current.lockedUntil, now + rule.lockSeconds * 1000);
      }

      const written = await store.write(key, next, found?.etag);
      if (written) {
        const allowed = mode === 'take' ? true : next.count < rule.limit && next.lockedUntil <= now;
        return decide(allowed, next, rule, now);
      }
    }
  } catch {
    throw httpError(503, 'retry_later', retryAfter(5)); // fail closed; the store error is not returned
  }
  throw httpError(503, 'retry_later', retryAfter(5)); // too many lost races
}

/** Counts one attempt if the subject is under the limit. Use for chat, jobs, approvals and bookings. */
export function take(store: CounterStore, rule: LimitRule, subject: string, now: number = Date.now()): Promise<Decision> {
  return update(store, rule, subject, now, 'take');
}

/** Counts one failure, even past the limit, and locks the subject once `limit` is reached (rules with lockSeconds). */
export function recordFailure(store: CounterStore, rule: LimitRule, subject: string, now: number = Date.now()): Promise<Decision> {
  return update(store, rule, subject, now, 'failure');
}

/** Reads the state without counting (for example the approvals left today). */
export async function peek(store: CounterStore, rule: LimitRule, subject: string, now: number = Date.now()): Promise<Decision> {
  const key = keyFor(rule, subject, now);
  try {
    const found = await store.read(key);
    const current = baseRecord(found, rule, now);
    const allowed = current.lockedUntil <= now && current.count < rule.limit;
    return decide(allowed, current, rule, now);
  } catch {
    throw httpError(503, 'retry_later', retryAfter(5));
  }
}

/** Turns a refused decision into 429 with Retry-After and the caller's code (for example approvals_exhausted). */
export function enforce(decision: Decision, code: 'rate_limited' | 'approvals_exhausted' | 'deploy_budget_blocked'): void {
  if (!decision.allowed) {
    throw httpError(429, code, retryAfter(decision.retryAfterSeconds));
  }
}
