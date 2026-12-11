// Background agent jobs (docs/04 section 5, docs/03 section 4, long-running-jobs skill).
//
// Blobs `agent-jobs` (strong consistency):
//   j/<id>   the job record: status, events (newest last, capped), proposal id, error code. Small (≤ 1 MB).
//   c/<id>   the checkpoint: the message history, written when a job pauses or stops on an error, so a resume can
//            continue it. A resume creates a NEW job (status queued) that names the old one; the old record is
//            never re-queued.
//
// The trigger is signed by console.ts after its full guard: x-job-ts (Unix seconds) and
// x-job-sig = hex HMAC-SHA256(JOB_SIGNING_SECRET, `${jobId}.${ts}`). The background function recomputes it in
// constant time, refuses a ts more than 60 s old or 5 s in the future, and runs the job only if it wins the single
// queued → running compare-and-swap. A replayed or duplicated trigger therefore never runs a job twice.
//
// Job status codes (in-band, never an HTTP status; docs/03 section 4): error codes are disabled (kill switch, Z1), budget_reached,
// token_budget_exhausted, agent_busy, agent_timeout, agent_error, refusal, max_tokens, github_*, no_proposal.

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { BlobStore } from './common';
import { ConsoleError, STRONG, UUID_RE, updateJSON, writeIf } from './common';

export type JobStatus = 'queued' | 'running' | 'paused' | 'proposal_ready' | 'done' | 'error';
export type JobEventType = 'status' | 'text' | 'tool' | 'proposal' | 'error';

export interface JobEvent { t: string; type: JobEventType; text: string }

export interface JobRecord {
  version: 1;
  id: string;
  agent: string;
  created_by: string;
  task: string;
  status: JobStatus;
  created_at: string;
  updated_at: string;
  events: JobEvent[];
  steps: number;
  proposal_id?: string;
  error?: string;
  resume_of?: string;
}

export const TASK_MAX_CHARS = 8_000;
export const MAX_EVENTS = 100;
export const EVENT_TEXT_MAX = 600;
export const TRIGGER_MAX_AGE_S = 60;
export const TRIGGER_MAX_SKEW_S = 5;
export const STALL_MS = 2 * 60_000;
/** Stop well inside the 15-minute background limit and save a checkpoint. */
export const JOB_DEADLINE_MS = 13 * 60_000;
export const MAX_STEPS = 12;

const jKey = (id: string) => `j/${id}`;
const cKey = (id: string) => `c/${id}`;

// ---------------------------------------------------------------- signed trigger

export function signTrigger(secret: string, jobId: string, ts: number): string {
  return createHmac('sha256', secret).update(`${jobId}.${ts}`).digest('hex');
}

/** Constant-time check of the trigger headers. Returns false on anything malformed, old or in the future. */
export function verifyTrigger(secret: string | undefined, jobId: unknown, tsHeader: string | null, sigHeader: string | null,
  nowMs: number): boolean {
  if (!secret || Buffer.byteLength(secret) < 32 || typeof jobId !== 'string' || !UUID_RE.test(jobId)) return false;
  if (!tsHeader || !/^\d{1,12}$/.test(tsHeader) || !sigHeader || !/^[0-9a-f]{64}$/.test(sigHeader)) return false;
  const ts = Number(tsHeader);
  const now = Math.floor(nowMs / 1000);
  if (now - ts > TRIGGER_MAX_AGE_S || ts - now > TRIGGER_MAX_SKEW_S) return false;
  const expected = Buffer.from(signTrigger(secret, jobId, ts), 'hex');
  const got = Buffer.from(sigHeader, 'hex');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

// ---------------------------------------------------------------- records

const clip = (s: string, n: number) => {
  // eslint-disable-next-line no-control-regex
  const c = s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  return c.length > n ? c.slice(0, n - 1) + '…' : c;
};

/** Argus budget ruling 3: at most this many jobs queued or running (not stalled) at once. */
export const MAX_ACTIVE_JOBS = 2;

/**
 * Jobs that are queued or running and not stalled (stalled jobs no longer call Claude, and a stalled queued job can
 * no longer start).
 * Known limit: the store lists keys in key order and the keys are random UUIDs, so `slice(-limit)` is NOT the newest
 * `limit` jobs. Past `limit` stored jobs, an active job can be missed and the count can read low (more than
 * MAX_ACTIVE_JOBS could run). Fine at today's volume (10 jobs a day per user); a time-ordered index key or pruning of
 * old job records is needed before the store holds 500 jobs.
 */
export async function countActiveJobs(store: BlobStore, now: number, limit = 500): Promise<number> {
  const { blobs } = await store.list({ prefix: 'j/' });
  let n = 0;
  for (const b of blobs.slice(-limit)) {
    const j = (await store.get(b.key, STRONG)) as JobRecord | null;
    if (!j) continue;
    const view = jobView(j, now);
    if (view.status === 'queued' || view.status === 'running') n++;
  }
  return n;
}

export async function createJob(store: BlobStore, input: { agent: string; userId: string; task: string; resumeOf?: string },
  now: number): Promise<JobRecord> {
  const stamp = new Date(now).toISOString();
  const job: JobRecord = {
    version: 1, id: randomUUID(), agent: input.agent, created_by: input.userId, task: input.task, status: 'queued',
    created_at: stamp, updated_at: stamp, events: [{ t: stamp, type: 'status', text: 'queued' }], steps: 0,
    ...(input.resumeOf ? { resume_of: input.resumeOf } : {}),
  };
  if (!(await writeIf(store, jKey(job.id), job, { onlyIfNew: true }))) throw new ConsoleError(503, 'retry_later');
  return job;
}

export async function getJob(store: BlobStore, id: unknown): Promise<JobRecord | null> {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  return (await store.get(jKey(id), STRONG)) as JobRecord | null;
}

/** queued → running exactly once (onlyIfMatch on the ETag just read). null = not ours to run. */
export async function claimJob(store: BlobStore, id: string, now: number): Promise<JobRecord | null> {
  const entry = await store.getWithMetadata(jKey(id), STRONG);
  const job = entry?.data as JobRecord | undefined;
  if (!job || !entry?.etag || job.status !== 'queued') return null;
  const stamp = new Date(now).toISOString();
  const next: JobRecord = { ...job, status: 'running', updated_at: stamp, events: [...job.events, { t: stamp, type: 'status', text: 'running' }] };
  return (await writeIf(store, jKey(id), next, { onlyIfMatch: entry.etag })) ? next : null;
}

/** Appends an event (and optional field changes) with optimistic concurrency. Keeps the last MAX_EVENTS. */
export async function updateJob(store: BlobStore, id: string, now: number, event: { type: JobEventType; text: string } | null,
  patch: Partial<Pick<JobRecord, 'status' | 'proposal_id' | 'error' | 'steps'>> = {}): Promise<JobRecord | null> {
  const stamp = new Date(now).toISOString();
  return updateJSON<JobRecord>(store, jKey(id), (cur) => {
    if (!cur) return undefined;
    const events = event ? [...cur.events, { t: stamp, type: event.type, text: clip(event.text, EVENT_TEXT_MAX) }].slice(-MAX_EVENTS) : cur.events;
    return { ...cur, ...patch, events, updated_at: stamp };
  });
}

export async function saveCheckpoint(store: BlobStore, id: string, messages: BetaMessageParam[]): Promise<void> {
  await store.setJSON(cKey(id), { version: 1, messages });
}

export async function loadCheckpoint(store: BlobStore, id: string): Promise<BetaMessageParam[] | null> {
  const v = (await store.get(cKey(id), STRONG)) as { messages?: unknown } | null;
  return Array.isArray(v?.messages) ? (v.messages as BetaMessageParam[]) : null;
}

export interface JobView {
  id: string;
  agent: string;
  status: JobStatus | 'stalled';
  events: JobEvent[];
  proposal_id: string | null;
  error: string | null;
  updated_at: string;
  resumable: boolean;
}

/**
 * What `GET /api/console/job/:id` returns. `running` with no update for 2 minutes is reported as stalled, and so is
 * `queued` (Lloyd's review): Netlify answers 202 to every background trigger, so a run that fails before the claim
 * (bad or late signature, bad body, a Blobs error, the function never starting) leaves the job `queued` for ever.
 * Without this, two such jobs would count as active against MAX_ACTIVE_JOBS and block every new job with 429.
 * A stalled `queued` job can never start later: its only trigger is minted at creation and is refused once it is
 * older than TRIGGER_MAX_AGE_S (60 s), well before STALL_MS (120 s). So resuming it cannot run the same work twice.
 */
export function jobView(job: JobRecord, now: number): JobView {
  const stalled = (job.status === 'running' || job.status === 'queued') && now - Date.parse(job.updated_at) > STALL_MS;
  const status = stalled ? 'stalled' : job.status;
  return {
    id: job.id, agent: job.agent, status, events: job.events, proposal_id: job.proposal_id ?? null,
    error: job.error ?? null, updated_at: job.updated_at,
    resumable: status === 'paused' || status === 'stalled' || (status === 'error' && job.error !== 'budget_reached'),
  };
}

/** The agent-job body: { agent, task, resume_job_id? }. Returns null on anything else. */
export function validateJobBody(raw: unknown, isAgent: (name: unknown) => boolean): { agent: string; task: string; resumeJobId: string | null } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => !['agent', 'task', 'resume_job_id'].includes(k))) return null;
  if (!isAgent(o.agent)) return null;
  if (typeof o.task !== 'string' || o.task.trim() === '' || o.task.length > TASK_MAX_CHARS || o.task.includes('\0')) return null;
  const resume = o.resume_job_id;
  if (resume !== undefined && resume !== null && (typeof resume !== 'string' || !UUID_RE.test(resume))) return null;
  return { agent: o.agent as string, task: o.task, resumeJobId: (resume as string | undefined) ?? null };
}
