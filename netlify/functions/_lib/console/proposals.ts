// Proposals in the `proposals` Blobs store (docs/04 sections 3.3 and 6; docs/06 section 19 rows P2, P8, C6, C7, C8).
//
// Keys:
//   p/<id>      the proposal itself. Written ONCE (onlyIfNew) and never edited (row P8). It records the agent, model,
//               source (job or chat id), base commit SHA, each file's base blob SHA and a SHA-256 content hash.
//               CL-13: the structured diff shown to the human is stored INSIDE this record (`diffs`), so the record
//               the hash protects and the diff the human reads are one write-once object.
//   s/<id>      the state, the only key that changes: pending → committing → committed, or pending → rejected, or
//               pending|committing → stale. Every move is a compare-and-swap on the ETag (rows C7, C8).
//   last_committed  CL-12: { proposal_id, commit_sha, at } of the newest console commit, moved forward by CAS. Revert
//               reads it instead of scanning states.
//
// Approve is bound to what the human saw (row C6): the request carries the content hash; a mismatch, or a stored
// record that no longer hashes to its own hash, is 409 proposal_changed before any GitHub call. Only the request that
// wins `committing` talks to GitHub; a second Approve gets 409 already_committed with the same commit SHA. A crash
// after the ref update is healed by github.ts finding the proposal's trailer on main.
//
// Nothing here talks to the browser or reads process.env. The approvals (5/day) and deploy (warn 15, block 18)
// counters run before approveProposal() in the router (Wave 2, row K5).

import { createHash, randomUUID } from 'node:crypto';
import type { BlobStore } from './common';
import { ConsoleError, STRONG, UUID_RE, writeIf } from './common';
import type { AuditWriter } from './audit';
import { AuditWriteError } from './audit';
import type { FileDiff } from './diff';
import { diffFile, formatUnified } from './diff';
import type { CommitFile, CommitResult, RepoReader } from './github';
import { gitBlobSha } from './github';
import type { FileAction, ProposedFile } from './paths';
import { checkFiles } from './paths';

export type ProposalStatus = 'pending' | 'committing' | 'committed' | 'rejected' | 'stale';

export type ProposalFile = CommitFile;

export interface Proposal {
  version: 1;
  id: string;
  agent: string;
  model_id: string;
  /** CL-13: proposals come from agent jobs and from Revert only (chat has no tools). */
  source: { kind: 'job' | 'revert'; id: string };
  created_by: string;
  created_at: string;
  summary: string;
  base_sha: string;
  files: ProposalFile[];
  content_hash: string;
  /** Set when this proposal reverts an earlier console commit. */
  reverts?: { proposal_id: string; commit_sha: string };
  /** CL-13: the diff the human reviews, stored in the same write-once record. */
  diffs: FileDiff[];
}

export interface ProposalState {
  status: ProposalStatus;
  updated_at: string;
  by?: string;
  committing_since?: string;
  commit_sha?: string;
  commit_url?: string;
  reason?: string;
}

/** A `committing` claim older than this is considered abandoned (functions stop at 60 s) and can be taken over. */
export const COMMIT_LEASE_MS = 90_000;

const pKey = (id: string) => `p/${id}`;
export const LAST_COMMITTED_KEY = 'last_committed';
const sKey = (id: string) => `s/${id}`;

// ---------------------------------------------------------------- content hash (row P8)

/**
 * SHA-256 over a canonical JSON of what the human reviews and what gets committed: summary, base commit, and for
 * each file its path, action, base blob SHA and full content. Any change to any of them changes the hash.
 */
export function contentHash(p: Pick<Proposal, 'summary' | 'base_sha' | 'files'>): string {
  const canonical = JSON.stringify({
    v: 1,
    summary: p.summary,
    base_sha: p.base_sha,
    files: p.files.map((f) => [f.path, f.action, f.base_blob_sha, f.action === 'delete' ? '' : f.content]),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

// ---------------------------------------------------------------- creating (from a validated tool call)

export interface PrepareInput {
  summary: string;
  files: ProposedFile[];
  agent: string;
  modelId: string;
  source: { kind: 'job' | 'revert'; id: string };
  userId: string;
  reverts?: Proposal['reverts'];
}

export type PrepareResult = { ok: true; proposal: Proposal; diffs: FileDiff[] } | { ok: false; errors: string[] };

/**
 * Turns validated propose_change input (claude.ts validateProposeChange) into a proposal against the current main:
 * re-runs the path policy, records base SHAs, refuses actions that do not match main (create of an existing file,
 * update or delete of a missing one), no-op updates and files it cannot show as text, and builds the diffs.
 * Errors are safe to return to the model as an is_error tool_result; nothing is stored here.
 */
export async function prepareProposal(input: PrepareInput, repo: RepoReader, now = Date.now()): Promise<PrepareResult> {
  // CL-13: only agent jobs and Revert create proposals (chat has no tools); checked at runtime, not just by type.
  const src = input.source as { kind?: unknown; id?: unknown } | null | undefined;
  if (!src || (src.kind !== 'job' && src.kind !== 'revert') || typeof src.id !== 'string' || !src.id) {
    return { ok: false, errors: ['proposal source must be an agent job or a revert'] };
  }
  const policy = checkFiles(input.files);
  if (policy.length) return { ok: false, errors: policy };
  const baseSha = await repo.getHeadSha();
  const errors: string[] = [];
  const files: ProposalFile[] = [];
  const diffs: FileDiff[] = [];
  for (const f of input.files) {
    const current = await repo.getFile(f.path, baseSha);
    const action: FileAction = f.action;
    if (action === 'create' && current) { errors.push(`${f.path}: already exists on main; use update`); continue; }
    if (action !== 'create' && !current) { errors.push(`${f.path}: does not exist on main; use create`); continue; }
    if (current && current.text === null) { errors.push(`${f.path}: binary or too large to review; not editable here`); continue; }
    if (action === 'update' && current && gitBlobSha(f.content) === current.sha) { errors.push(`${f.path}: no change`); continue; }
    files.push({ path: f.path, action, content: action === 'delete' ? '' : f.content, base_blob_sha: current ? current.sha : null });
    const diff = diffFile(f.path, action, current?.text ?? '', action === 'delete' ? '' : f.content);
    // CL-1 (Argus): a hunk is never dropped from review. A diff that would be cut short is refused outright.
    if (diff.truncated) { errors.push(`${f.path}: too many lines to review; split the change into smaller proposals`); continue; }
    diffs.push(diff);
  }
  if (errors.length) return { ok: false, errors };
  const base = { summary: input.summary, base_sha: baseSha, files };
  const proposal: Proposal = {
    version: 1,
    id: randomUUID(),
    agent: input.agent,
    model_id: input.modelId,
    source: input.source,
    created_by: input.userId,
    created_at: new Date(now).toISOString(),
    ...base,
    content_hash: contentHash(base),
    ...(input.reverts ? { reverts: input.reverts } : {}),
    diffs,
  };
  return { ok: true, proposal, diffs };
}

/** Stores a prepared proposal: record and diff written once, then the `pending` state. Audits proposal_created. */
export async function saveProposal(store: BlobStore, prepared: { proposal: Proposal },
  audit: AuditWriter | null, now = Date.now()): Promise<{ id: string; content_hash: string }> {
  const { proposal } = prepared;
  if (!(await writeIf(store, pKey(proposal.id), proposal, { onlyIfNew: true }))) throw new ConsoleError(409, 'invalid_transition', { details: ['proposal id exists'] });
  const state: ProposalState = { status: 'pending', updated_at: new Date(now).toISOString() };
  await writeIf(store, sKey(proposal.id), state, { onlyIfNew: true });
  await audit?.({
    event: 'proposal_created', userId: proposal.created_by, agent: proposal.agent, proposalId: proposal.id,
    jobId: proposal.source.kind === 'job' ? proposal.source.id : null, files: proposal.files.map((f) => f.path),
    code: proposal.content_hash.slice(0, 16),
  });
  return { id: proposal.id, content_hash: proposal.content_hash };
}

// ---------------------------------------------------------------- reading

const validId = (id: unknown): id is string => typeof id === 'string' && UUID_RE.test(id);

async function load(store: BlobStore, id: unknown): Promise<{ proposal: Proposal; state: ProposalState; etag: string }> {
  if (!validId(id)) throw new ConsoleError(404, 'not_found');
  const proposal = (await store.get(pKey(id), STRONG)) as Proposal | null;
  const entry = await store.getWithMetadata(sKey(id), STRONG);
  if (!proposal || !entry?.data || !entry.etag) throw new ConsoleError(404, 'not_found');
  return { proposal, state: entry.data as ProposalState, etag: entry.etag };
}

export interface ProposalView {
  id: string;
  agent: string;
  model_id: string;
  summary: string;
  base_sha: string;
  status: ProposalStatus;
  content_hash: string;
  created_at: string;
  commit_sha: string | null;
  commit_url: string | null;
  files: Array<{ path: string; action: FileAction; diff: FileDiff; text: string }>;
}

/** For `GET /api/console/proposal/:id`: the summary, the state and every file's diff (structured and as text). */
export async function getProposalView(store: BlobStore, id: unknown): Promise<ProposalView> {
  const { proposal, state } = await load(store, id);
  const diffs = Array.isArray(proposal.diffs) ? proposal.diffs : [];
  return {
    id: proposal.id,
    agent: proposal.agent,
    model_id: proposal.model_id,
    summary: proposal.summary,
    base_sha: proposal.base_sha,
    status: state.status,
    content_hash: proposal.content_hash,
    created_at: proposal.created_at,
    commit_sha: state.commit_sha ?? null,
    commit_url: state.commit_url ?? null,
    files: proposal.files.map((f) => {
      const diff = diffs.find((d) => d.path === f.path) ?? diffFile(f.path, f.action, '', f.content);
      return { path: f.path, action: f.action, diff, text: formatUnified(diff) };
    }),
  };
}

// ---------------------------------------------------------------- approve and reject

/** The GitHub side of Approve (GitHubClient implements it). */
export interface Committer {
  commitProposal(input: { proposalId: string; userId: string; summary: string; files: readonly CommitFile[] }): Promise<CommitResult>;
}

export interface ApproveInput {
  id: unknown;
  /** The content hash the human's screen showed (row C6). */
  contentHash: unknown;
  userId: string;
}

async function setState(store: BlobStore, id: string, etag: string, next: ProposalState): Promise<boolean> {
  return writeIf(store, sKey(id), next, { onlyIfMatch: etag });
}

/** Writes a state, re-reading the ETag a few times; used only by the request that owns `committing`. */
async function forceState(store: BlobStore, id: string, next: ProposalState): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const e = await store.getWithMetadata(sKey(id), STRONG);
    if (e?.etag && (await setState(store, id, e.etag, next))) return;
  }
  throw new ConsoleError(503, 'retry_later', { details: ['could not record proposal state'] });
}

/**
 * The record checks of Approve, with no state change: row C6 (bound to what the human saw, and the record still being
 * what was hashed) and CL-1 (a stored diff cut short or missing is never committed). Audits and throws 409.
 */
async function assertRecordSound(proposal: Proposal, input: ApproveInput, audit: AuditWriter | null): Promise<void> {
  if (typeof input.contentHash !== 'string' || input.contentHash !== proposal.content_hash || contentHash(proposal) !== proposal.content_hash) {
    await audit?.({ event: 'approve_failed', userId: input.userId, proposalId: proposal.id, code: 'proposal_changed' });
    throw new ConsoleError(409, 'proposal_changed');
  }
  if (!Array.isArray(proposal.diffs) || proposal.diffs.length !== proposal.files.length || proposal.diffs.some((d) => d.truncated)) {
    await audit?.({ event: 'approve_failed', userId: input.userId, proposalId: proposal.id, code: 'diff_incomplete' });
    throw new ConsoleError(409, 'diff_incomplete');
  }
}

/**
 * Z6: the same record checks as approveProposal, run by console.ts BEFORE it takes one of the day's approvals or a
 * deploy slot, so a corrupt record (proposal_changed, diff_incomplete) costs neither. approveProposal runs them again.
 */
export async function checkProposalRecord(store: BlobStore, input: ApproveInput, audit: AuditWriter | null): Promise<void> {
  const { proposal } = await load(store, input.id);
  await assertRecordSound(proposal, input, audit);
}

export async function approveProposal(store: BlobStore, github: Committer, input: ApproveInput,
  audit: AuditWriter | null, now = Date.now()): Promise<{ commit_sha: string; commit_url: string; already_committed: boolean }> {
  const { proposal, state, etag } = await load(store, input.id);
  const id = proposal.id;
  const stamp = new Date(now).toISOString();

  // Row C6 and CL-1, again here (Z6 runs them before the approval is taken too). No GitHub call otherwise.
  await assertRecordSound(proposal, input, audit);
  if (state.status === 'committed') {
    throw new ConsoleError(409, 'already_committed', { data: { commit_sha: state.commit_sha ?? null, commit_url: state.commit_url ?? null } });
  }
  if (state.status === 'committing') {
    const since = Date.parse(state.committing_since ?? '');
    if (Number.isFinite(since) && now - since < COMMIT_LEASE_MS) throw new ConsoleError(409, 'already_committed', { data: { commit_sha: null, commit_url: null } });
    // An abandoned claim: take it over below. github.ts finds the commit by its trailer if it had landed.
  } else if (state.status !== 'pending') {
    throw new ConsoleError(409, 'invalid_transition', { data: { status: state.status } });
  }

  // CL-11: the pre-commit entry is strict: no audit record, no commit (and nothing claimed yet).
  try {
    await audit?.({ event: 'approve', userId: input.userId, proposalId: id, agent: proposal.agent,
      files: proposal.files.map((f) => f.path), contentHash: proposal.content_hash, strict: true });
  } catch (err) {
    if (err instanceof AuditWriteError) throw new ConsoleError(503, 'retry_later', { retryAfterSeconds: 5, details: ['audit unavailable'] });
    throw err;
  }

  // Row C7: only the request that wins `committing` talks to GitHub.
  const claimed = await setState(store, id, etag, { status: 'committing', updated_at: stamp, by: input.userId, committing_since: stamp });
  if (!claimed) throw new ConsoleError(409, 'already_committed', { data: { commit_sha: null, commit_url: null } });

  let result: CommitResult;
  try {
    result = await github.commitProposal({ proposalId: id, userId: input.userId, summary: proposal.summary, files: proposal.files });
  } catch (err) {
    const code = err instanceof ConsoleError ? err.code : 'internal';
    const terminal = code === 'stale_proposal' || code === 'path_protected';
    await forceState(store, id, terminal
      ? { status: 'stale', updated_at: new Date(now).toISOString(), by: input.userId, reason: code }
      : { status: 'pending', updated_at: new Date(now).toISOString() });
    await audit?.({ event: terminal ? 'stale_proposal' : 'approve_failed', userId: input.userId, proposalId: id, code });
    throw err;
  }
  await forceState(store, id, {
    status: 'committed', updated_at: new Date(now).toISOString(), by: input.userId,
    commit_sha: result.commitSha, commit_url: result.commitUrl,
  });
  await advanceLastCommitted(store, { proposal_id: id, commit_sha: result.commitSha, at: new Date(now).toISOString() });
  await audit?.({ event: 'commit', userId: input.userId, proposalId: id, commitSha: result.commitSha,
    contentHash: proposal.content_hash, code: result.alreadyCommitted ? 'recovered' : 'committed' });
  return { commit_sha: result.commitSha, commit_url: result.commitUrl, already_committed: result.alreadyCommitted };
}

export const REJECT_REASON_MAX = 500;

/** Row C8: pending → rejected once. A rejected proposal can never be approved. */
export async function rejectProposal(store: BlobStore, input: { id: unknown; userId: string; reason?: unknown },
  audit: AuditWriter | null, now = Date.now()): Promise<{ status: 'rejected' }> {
  const { proposal, state, etag } = await load(store, input.id);
  if (state.status === 'committed' || state.status === 'committing') throw new ConsoleError(409, 'already_committed', { data: { commit_sha: state.commit_sha ?? null, commit_url: state.commit_url ?? null } });
  if (state.status !== 'pending') throw new ConsoleError(409, 'invalid_transition', { data: { status: state.status } });
  const reason = typeof input.reason === 'string' ? input.reason.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, REJECT_REASON_MAX) : undefined;
  const ok = await setState(store, proposal.id, etag, {
    status: 'rejected', updated_at: new Date(now).toISOString(), by: input.userId, ...(reason ? { reason } : {}),
  });
  if (!ok) throw new ConsoleError(409, 'invalid_transition');
  await audit?.({ event: 'reject', userId: input.userId, proposalId: proposal.id, agent: proposal.agent });
  return { status: 'rejected' };
}

export interface LastCommitted { proposal_id: string; commit_sha: string; at: string }

/**
 * CL-12: moves the last_committed pointer forward by compare-and-swap (onlyIfNew for the first one, onlyIfMatch on
 * the ETag after that). An older commit never replaces a newer one. A lost race re-reads and tries again.
 */
export async function advanceLastCommitted(store: BlobStore, next: LastCommitted): Promise<boolean> {
  for (let i = 0; i < 5; i++) {
    const cur = await store.getWithMetadata(LAST_COMMITTED_KEY, STRONG);
    const data = cur?.data as LastCommitted | null | undefined;
    if (data && data.at > next.at) return false;
    if (data && data.proposal_id === next.proposal_id) return true;
    const ok = cur?.etag
      ? await writeIf(store, LAST_COMMITTED_KEY, next, { onlyIfMatch: cur.etag })
      : await writeIf(store, LAST_COMMITTED_KEY, next, { onlyIfNew: true });
    if (ok) return true;
  }
  return false;
}

/** The newest committed console proposal, for "Revert last agent commit" (docs/04 section 6), via the CL-12 pointer. */
export async function lastCommitted(store: BlobStore): Promise<{ proposal: Proposal; state: ProposalState } | null> {
  const ptr = (await store.get(LAST_COMMITTED_KEY, STRONG)) as LastCommitted | null;
  if (!ptr || !validId(ptr.proposal_id)) return null;
  const proposal = (await store.get(pKey(ptr.proposal_id), STRONG)) as Proposal | null;
  const state = (await store.get(sKey(ptr.proposal_id), STRONG)) as ProposalState | null;
  if (!proposal || state?.status !== 'committed') return null;
  return { proposal, state };
}
