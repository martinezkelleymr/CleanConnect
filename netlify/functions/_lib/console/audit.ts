// The console audit log (docs/04 section 3.3, agent-console-ops skill): an append-only list in the `audit` Blobs
// store, kept 12 months. One key per entry, `<YYYY-MM>/<ISO time>-<random>`, so a month lists by prefix and a write
// never races another write.
//
// Never stored: secrets, tokens, cookies, full prompts, chat text or personal data. Entries take only allow-listed
// fields; strings are cut short and anything shaped like a token is redacted. The IP is stored as an HMAC (keyed,
// so it cannot be reversed by hashing every IPv4 address).

import { createHmac, randomBytes } from 'node:crypto';
import type { BlobStore } from './common';
import { utcMonthKey } from './common';

// login_fail and login_locked are no longer written (the console password is gone); they stay in the type because
// entries from before the change are kept for 12 months and read back with this type.
export type AuditEvent =
  | 'login_ok' | 'login_rate_limited' | 'login_fail' | 'login_locked' | 'logout' | 'session_revoked'
  | 'chat' | 'chat_not_configured'
  | 'job_start' | 'job_end'
  | 'proposal_created' | 'proposal_invalid'
  | 'approve' | 'approve_failed' | 'commit' | 'reject' | 'revert'
  | 'stale_proposal' | 'github_not_configured' | 'github_token_expiring'
  | 'budget_reached' | 'token_budget_exhausted'
  | 'kill_switch' | 'alert';

export interface AuditInput {
  event: AuditEvent;
  userId?: string | null;
  /** Hash with hashIp() before passing. */
  ipHash?: string | null;
  agent?: string | null;
  jobId?: string | null;
  proposalId?: string | null;
  files?: readonly string[] | null;
  commitSha?: string | null;
  /** A short safe code: an error code, a refusal reason, a stop reason. */
  code?: string | null;
  /** Small numbers only (token counts, cents, file counts). */
  counts?: Readonly<Record<string, number>> | null;
  /** CL-11: the full SHA-256 content hash of a proposal (64 hex). */
  contentHash?: string | null;
  /**
   * CL-11: strict entries must be written. The writer throws (AuditWriteError) when the entry is invalid or the store
   * refuses it, so the caller stops (the pre-commit Approve entry: no commit without its audit record).
   */
  strict?: boolean;
}

export interface AuditEntry {
  t: string;
  event: AuditEvent;
  user_id?: string;
  ip_hash?: string;
  agent?: string;
  job_id?: string;
  proposal_id?: string;
  files?: string[];
  commit_sha?: string;
  code?: string;
  counts?: Record<string, number>;
  content_hash?: string;
}

export const AUDIT_RETENTION_MONTHS = 12;

// Shapes that must never be written (docs/03 section 4 secret scan list, plus bearer/JWT-ish strings).
const SECRETISH = /(sk-ant-|github_pat_|ghp_|gho_|ghs_|sb_secret_|sbp_|sk_live_|sk_test_|rk_live_|rk_test_|whsec_|eyJ[\w-]{8,}\.|-----BEGIN)/i;

function clean(v: unknown, max: number, pattern?: RegExp): string | undefined {
  if (typeof v !== 'string' || v === '') return undefined;
  if (SECRETISH.test(v)) return '[redacted]';
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, max);
  if (pattern && !pattern.test(s)) return '[invalid]';
  return s;
}

/** Builds the stored entry: allow-listed fields only, cut and redacted. Exported for tests. */
export function toEntry(input: AuditInput, now: number): AuditEntry {
  const e: AuditEntry = { t: new Date(now).toISOString(), event: input.event };
  const set = <K extends keyof AuditEntry>(k: K, v: AuditEntry[K] | undefined) => { if (v !== undefined) e[k] = v; };
  set('user_id', clean(input.userId, 64, /^[0-9a-f-]{36}$/i));
  set('ip_hash', clean(input.ipHash, 64, /^[0-9a-f]{16,64}$/));
  set('agent', clean(input.agent, 64, /^[a-z0-9-]+$/));
  set('job_id', clean(input.jobId, 64, /^[\w-]+$/));
  set('proposal_id', clean(input.proposalId, 64, /^[\w-]+$/));
  set('commit_sha', clean(input.commitSha, 40, /^[0-9a-f]{40}$/));
  set('code', clean(input.code, 64, /^[\w.:-]+$/));
  set('content_hash', clean(input.contentHash, 64, /^[0-9a-f]{64}$/));
  if (Array.isArray(input.files)) {
    e.files = input.files.slice(0, 20).map((f) => clean(f, 300) ?? '[invalid]');
  }
  if (input.counts && typeof input.counts === 'object') {
    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries(input.counts).slice(0, 10)) {
      if (/^[a-z_]{1,32}$/.test(k) && Number.isSafeInteger(v)) counts[k] = v;
    }
    if (Object.keys(counts).length) e.counts = counts;
  }
  return e;
}

/** Keyed hash of the caller's IP (hex, 32 chars). The key is a Functions-only secret, never the IP itself. */
export function hashIp(ip: string | null | undefined, key: string): string | null {
  if (!ip || !key) return null;
  return createHmac('sha256', key).update(`ip.${ip}`).digest('hex').slice(0, 32);
}

export type AuditWriter = (input: AuditInput) => Promise<void>;

/** Thrown only for `strict` entries that could not be written. */
export class AuditWriteError extends Error {
  constructor(readonly reason: 'invalid_entry' | 'write_failed') { super(`audit ${reason}`); this.name = 'AuditWriteError'; }
}

/** A strict entry fails when a given id field did not survive cleaning ('[invalid]', '[redacted]' or dropped). */
function strictProblem(input: AuditInput, e: AuditEntry): boolean {
  const pairs: Array<[unknown, string | undefined]> = [
    [input.userId, e.user_id], [input.proposalId, e.proposal_id], [input.contentHash, e.content_hash], [input.commitSha, e.commit_sha],
  ];
  return pairs.some(([given, stored]) => given != null && given !== '' && (stored === undefined || stored.startsWith('[')));
}

/**
 * Returns a writer bound to the `audit` store. Writing never throws into the caller's flow (except `strict` entries): an audit failure is
 * reported through `onError` (log the code only) and the action's own result stands. The caller decides whether an
 * action must stop when it cannot be audited; Approve logs before and after the commit.
 */
export function createAuditLog(store: BlobStore, opts: { now?: () => number; onError?: (err: unknown) => void } = {}): AuditWriter {
  const now = opts.now ?? Date.now;
  let seq = 0;
  return async (input) => {
    const t = now();
    const entry = toEntry(input, t);
    if (input.strict && strictProblem(input, entry)) throw new AuditWriteError('invalid_entry');
    // ISO time, then a per-instance sequence (stable order within one instance and millisecond), then randomness
    // (no collision across instances). Entries from two instances in the same millisecond have no defined order.
    seq = (seq + 1) % 1_000_000;
    const key = `${utcMonthKey(t)}/${entry.t}-${String(seq).padStart(6, '0')}-${randomBytes(6).toString('hex')}`;
    try {
      await store.setJSON(key, entry, { onlyIfNew: true });
    } catch (err) {
      opts.onError?.(err);
      if (input.strict) throw new AuditWriteError('write_failed');
    }
  };
}

/** Reads one month's entries, oldest first (for the weekly review). */
export async function readAuditMonth(store: BlobStore, month: string, limit = 500): Promise<AuditEntry[]> {
  if (!/^\d{4}-\d{2}$/.test(month)) return [];
  const { blobs } = await store.list({ prefix: `${month}/` });
  const out: AuditEntry[] = [];
  for (const b of blobs.slice(0, limit)) {
    const v = await store.get(b.key, { type: 'json', consistency: 'strong' });
    if (v && typeof v === 'object') out.push(v as AuditEntry);
  }
  return out;
}

/** Deletes months older than the retention window. Returns the number of deleted entries. */
export async function pruneAudit(store: BlobStore, now: number, keepMonths = AUDIT_RETENTION_MONTHS): Promise<number> {
  const d = new Date(now);
  const oldestKept = utcMonthKey(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (keepMonths - 1), 1));
  const { blobs } = await store.list();
  let n = 0;
  for (const b of blobs) {
    const month = b.key.slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(month) && month < oldestKept) { await store.delete(b.key); n++; }
  }
  return n;
}
