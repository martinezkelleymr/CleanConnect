// Shared pieces for the Agent Console libraries (docs/04-agent-console.md).
//
// - BlobStore: the narrow slice of the @netlify/blobs store API these libraries use. In a function, pass
//   getStore({ name, consistency: "strong" }); in tests, pass createMemoryStore(). Keeping the interface here
//   means the libraries import no SDK and stay unit-testable.
// - ConsoleError: a typed error with an HTTP status and a safe code from docs/03 section 4. Wave 2 maps it to
//   a Response in one place (_lib/http.ts). The message is never sent to the browser.
// - Time helpers: the America/New_York day (approvals, daily budget) and the UTC month (Anthropic spend resets
//   at 00:00 UTC on the 1st).

import { HttpError, retryAfter } from '../http';

export interface BlobWriteResult {
  modified: boolean;
  etag?: string;
}

export interface BlobEntry {
  data: unknown;
  etag?: string;
}

/** The subset of a Netlify Blobs store we rely on. Conditional writes need @netlify/blobs with onlyIfMatch support. */
export interface BlobStore {
  get(key: string, opts: { type: 'json'; consistency?: 'strong' | 'eventual' }): Promise<unknown>;
  getWithMetadata(key: string, opts: { type: 'json'; consistency?: 'strong' | 'eventual' }): Promise<BlobEntry | null>;
  setJSON(
    key: string,
    value: unknown,
    opts?: { onlyIfMatch?: string; onlyIfNew?: boolean },
  ): Promise<BlobWriteResult | void>;
  delete(key: string): Promise<void>;
  list(opts?: { prefix?: string }): Promise<{ blobs: Array<{ key: string; etag?: string }> }>;
}

export const STRONG = { type: 'json', consistency: 'strong' } as const;

/**
 * A console error. It IS an HttpError (_lib/http.ts), so toResponse() and withErrors() keep its status and code,
 * add Retry-After for a 429 or 503 that names a wait, and add the safe `data` fields next to `error`.
 * `details` stay on the server (tool_result for the model, the audit log); they never reach the browser.
 */
export class ConsoleError extends HttpError {
  readonly retryAfterSeconds: number | undefined;
  /** Validation details for the model (tool_result) or the audit log. Never sent to the browser as-is. */
  readonly details: string[] | undefined;
  constructor(status: number, code: string, opts: {
    retryAfterSeconds?: number; details?: string[]; data?: Record<string, string | number | boolean | null>;
  } = {}) {
    super(status, code, opts.retryAfterSeconds !== undefined ? retryAfter(opts.retryAfterSeconds) : {}, opts.data);
    this.name = 'ConsoleError';
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.details = opts.details;
  }
}

/**
 * A conditional write. Returns true if this caller won. A store that returns nothing (no conditional-write support)
 * fails closed: we cannot prove the write was exclusive.
 */
export async function writeIf(
  store: BlobStore,
  key: string,
  value: unknown,
  cond: { onlyIfMatch: string } | { onlyIfNew: true },
): Promise<boolean> {
  const res = await store.setJSON(key, value, cond);
  if (!res || typeof res.modified !== 'boolean') throw new ConsoleError(500, 'internal', { details: ['blobs store has no conditional writes'] });
  return res.modified;
}

/**
 * Read-modify-write with optimistic concurrency. `update` gets the current value (or null) and returns the new
 * value, or `undefined` to leave it unchanged. Retries a lost race a few times, then fails with 503.
 */
export async function updateJSON<T>(
  store: BlobStore,
  key: string,
  update: (current: T | null) => T | undefined,
  attempts = 5,
): Promise<T | null> {
  for (let i = 0; i < attempts; i++) {
    const entry = await store.getWithMetadata(key, STRONG);
    const current = (entry?.data ?? null) as T | null;
    const next = update(current);
    if (next === undefined) return current;
    const won = entry?.etag
      ? await writeIf(store, key, next, { onlyIfMatch: entry.etag })
      : await writeIf(store, key, next, { onlyIfNew: true });
    if (won) return next;
  }
  throw new ConsoleError(503, 'retry_later', { details: [`lost the write race on ${key}`] });
}

/** An in-memory BlobStore with ETags and conditional writes, for tests and local runs. Values are deep-copied. */
export function createMemoryStore(): BlobStore & { dump(): Record<string, unknown> } {
  const data = new Map<string, { value: string; etag: string }>();
  let n = 0;
  const clone = (v: string) => JSON.parse(v) as unknown;
  return {
    async get(key) {
      const e = data.get(key);
      return e ? clone(e.value) : null;
    },
    async getWithMetadata(key) {
      const e = data.get(key);
      return e ? { data: clone(e.value), etag: e.etag } : null;
    },
    async setJSON(key, value, opts = {}) {
      const e = data.get(key);
      if (opts.onlyIfNew && e) return { modified: false };
      if (opts.onlyIfMatch !== undefined && (!e || e.etag !== opts.onlyIfMatch)) return { modified: false };
      const etag = `"${++n}"`;
      data.set(key, { value: JSON.stringify(value), etag });
      return { modified: true, etag };
    },
    async delete(key) {
      data.delete(key);
    },
    async list(opts = {}) {
      const prefix = opts.prefix ?? '';
      return {
        blobs: [...data.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, e]) => ({ key, etag: e.etag })),
      };
    },
    dump() {
      return Object.fromEntries([...data.entries()].map(([k, e]) => [k, clone(e.value)]));
    },
  };
}

// ---------------------------------------------------------------- time

const NY = 'America/New_York';
const nyParts = (ms: number) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: NY, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), mi: get('minute'), s: get('second') };
};

/** "YYYY-MM-DD" of the America/New_York day that contains `ms`. */
export function nyDayKey(ms: number): string {
  const p = nyParts(ms);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** The UTC offset of New York at `ms`, in milliseconds (negative: -5 h or -4 h). */
function nyOffsetMs(ms: number): number {
  const p = nyParts(ms);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant of the next midnight in New York after `ms` (handles DST changes). */
export function nextNyMidnight(ms: number): number {
  const p = nyParts(ms);
  const localMidnightAsUtc = Date.UTC(p.y, p.m - 1, p.d + 1, 0, 0, 0);
  let t = localMidnightAsUtc - nyOffsetMs(ms);
  t = localMidnightAsUtc - nyOffsetMs(t); // correct once if the offset changes before midnight
  return t;
}

/** "YYYY-MM" of the UTC month that contains `ms`. */
export function utcMonthKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** 00:00 UTC on the 1st of the month after `ms`. */
export function nextUtcMonthStart(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0);
}

export const secondsUntil = (from: number, to: number) => Math.max(1, Math.ceil((to - from) / 1000));

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether API base-URL overrides (ANTHROPIC_BASE_URL, GITHUB_API_URL) may be honored: only with CC_TEST_MODE=1 and
 * never in the Production context (Tessa and Argus, 2026-12-10). Outside test mode the overrides are ignored, so a
 * leaked or mistaken env var cannot send the GitHub token or the Anthropic key to another host.
 */
/** CL-9 (Argus): CONTEXT must be present and one of the non-production contexts; unset counts as production. */
export const TEST_CONTEXTS: readonly string[] = ['dev', 'deploy-preview', 'branch-deploy'];
export function testOverridesAllowed(env: Record<string, string | undefined>): boolean {
  return env.CC_TEST_MODE === '1' && typeof env.CONTEXT === 'string' && TEST_CONTEXTS.includes(env.CONTEXT);
}

/** A loopback http(s) URL with no path, query or credentials: the only override target (local mocks). */
export function isLoopbackBase(base: string): boolean {
  let u: URL;
  try { u = new URL(base); } catch { return false; }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return false;
  return (u.protocol === 'http:' || u.protocol === 'https:') && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
}
