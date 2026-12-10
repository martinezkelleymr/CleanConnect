// GitHub access for Approve and Revert (docs/04 section 6, github-commits-api skill, docs/06 section 19 rows G2-G5,
// C7, P7). One atomic commit to main with the Git Data API:
//   GET ref → GET commit (idempotency check on the trailer) → stale-base check (GET contents per path at head)
//   → POST tree (base_tree, mode 100644 only) → POST commit → PATCH ref (force:false); a non-fast-forward retries the
//   whole sequence once, then 409.
//
// Only these endpoints exist in this module (row G2): GET git/ref/heads/main, GET git/commits/:sha,
// GET contents/:path, POST git/trees, POST git/commits, PATCH git/refs/heads/main. No other ref, tag, merge,
// branch, list or delete call. A unit test fails on any other request.
//
// Configuration (all read by the caller from process.env inside the handler and passed in):
//   GITHUB_TOKEN    fine-grained PAT (D4). Unset → { ok:false, code:'github_not_configured' }: Approve answers 503
//                   github_not_configured, everything else in the console keeps working (lead, 2026-12-10).
//   GITHUB_REPO     "owner/name". Unset → github_not_configured.
//   GITHUB_API_URL  honored only when CC_TEST_MODE=1, CONTEXT is dev, deploy-preview or branch-deploy (CL-9) and the URL is a loopback mock
//                   (tests and QA); otherwise https://api.github.com. The token is never sent anywhere else.
// The token is never logged, returned or put in an error. Upstream error text never reaches the browser (row X7).

import { createHash } from 'node:crypto';
import { ConsoleError, isLoopbackBase, testOverridesAllowed } from './common';
import type { FileAction, ProposedFile } from './paths';
import { PathPolicyError, checkPath, encodePathForUrl, toTreeEntries } from './paths';

export const API_VERSION = '2026-03-10';
export const BRANCH = 'main';
const DEFAULT_API = 'https://api.github.com';

export interface GitHubConfig {
  token: string;
  owner: string;
  repo: string;
  apiBase: string;
}

export type ConfigResult = { ok: true; config: GitHubConfig } | { ok: false; status: 503; code: 'github_not_configured' };

export function readGitHubConfig(env: Record<string, string | undefined>): ConfigResult {
  const token = env.GITHUB_TOKEN?.trim();
  const repoFull = env.GITHUB_REPO?.trim();
  const m = repoFull ? /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(repoFull) : null;
  if (!token || !m || m[2] === '.' || m[2] === '..') return { ok: false, status: 503, code: 'github_not_configured' };
  return { ok: true, config: { token, owner: m[1] as string, repo: m[2] as string, apiBase: apiBaseFor(env) } };
}

/**
 * https://api.github.com, unless test mode allows an override (common.ts testOverridesAllowed) AND the override is
 * a loopback mock. Any other GITHUB_API_URL is ignored, so the token only ever goes to GitHub or a local mock.
 */
export function apiBaseFor(env: Record<string, string | undefined>): string {
  const override = env.GITHUB_API_URL?.trim().replace(/\/+$/, '');
  if (override && testOverridesAllowed(env) && isLoopbackBase(override)) return override;
  return DEFAULT_API;
}

/** `git hash-object` for UTF-8 text: compares a proposal's content with the blob already on main. */
export function gitBlobSha(text: string): string {
  const b = Buffer.from(text, 'utf8');
  return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
}

// ---------------------------------------------------------------- commit message (row P7)

export const TRAILER_PREFIX = 'Approved-via: CleanConnect Agent Console';
const TRAILER_LINE = /^\s*(approved-via|co-authored-by|signed-off-by|reviewed-by|acked-by|tested-by|reported-by|helped-by|suggested-by|change-id|claude-session|skip-checks)\s*:/i; // CL-14: skip-checks too
const SKIP_MARKER = /\[\s*(skip[\s_-]*ci|ci[\s_-]*skip|skip[\s_-]*netlify|netlify[\s_-]*skip|no[\s_-]*ci|skip[\s_-]*actions|actions[\s_-]*skip)\s*\]|\*\*\*NO_CI\*\*\*/gi;
// Control characters except \n, plus invisible and bidi characters (U+200B-U+200F, U+202A-U+202E, U+2066-U+2069, U+FEFF).
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\x00-\x09\x0b-\x1f\x7f​-‏‪-‮⁦-⁩﻿]/g;

export function trailerFor(proposalId: string, userId: string): string {
  return `${TRAILER_PREFIX} (proposal ${proposalId}, user ${userId})`;
}

/**
 * The server-built commit message: the summary's first line (≤ 72 characters), then its body (≤ 2,000 characters),
 * with unsafe characters, trailer-looking lines and CI/Netlify skip markers removed from the model's text, then our
 * own trailer exactly once.
 */
export function buildCommitMessage(summary: string, proposalId: string, userId: string): string {
  const cleaned = String(summary ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(UNSAFE_CHARS, '')
    .replace(SKIP_MARKER, '')
    .split('\n')
    .filter((l) => !TRAILER_LINE.test(l))
    .map((l) => l.trimEnd());
  while (cleaned.length && cleaned[0]!.trim() === '') cleaned.shift();
  const subject = (cleaned.shift() ?? '').trim().replace(/\s+/g, ' ').slice(0, 72).trim() || 'Agent Console change';
  const body = cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 2000).trim();
  return `${subject}\n\n${body ? body + '\n\n' : ''}${trailerFor(proposalId, userId)}`;
}

/** True when a commit message carries this proposal's trailer (idempotency key; any approving user). */
export function hasProposalTrailer(message: string, proposalId: string): boolean {
  const needle = `${TRAILER_PREFIX} (proposal ${proposalId},`;
  return message.split('\n').some((l) => l.startsWith(needle));
}

/** Parses `github-authentication-token-expiration` ("2027-01-31 12:00:00 UTC" or with an offset). */
export function parseTokenExpiry(header: string | null): number | null {
  if (!header) return null;
  const iso = header.trim().replace(' UTC', 'Z').replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T').replace(/ ([+-]\d{2}):?(\d{2})$/, '$1:$2');
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

export const TOKEN_WARN_MS = 14 * 24 * 60 * 60_000;
export const tokenExpiresSoon = (expiresAt: number | null, now = Date.now()) => expiresAt !== null && expiresAt - now <= TOKEN_WARN_MS;

// ---------------------------------------------------------------- client

export interface RepoFile {
  sha: string;
  size: number;
  /** UTF-8 text, or null when the file is binary, not valid UTF-8 or too large for the Contents API to inline. */
  text: string | null;
}

export interface CommitFile {
  path: string;
  action: FileAction;
  content: string;
  /** The blob SHA at proposal time; null for a create (the path must still be absent). */
  base_blob_sha: string | null;
}

export interface CommitResult {
  commitSha: string;
  commitUrl: string;
  /** True when main already had this proposal's commit (a retry after a lost response). Nothing was written. */
  alreadyCommitted: boolean;
  tokenExpiresAt: string | null;
}

/** What proposals.ts needs to read the repository (implemented by GitHubClient; easy to fake in tests). */
export interface RepoReader {
  getHeadSha(): Promise<string>;
  getFile(path: string, ref: string): Promise<RepoFile | null>;
}

type Json = Record<string, unknown>;
const SHA = /^[0-9a-f]{40}$/;

export class GitHubClient implements RepoReader {
  readonly config: GitHubConfig;
  private readonly fetchImpl: typeof fetch;
  /** Last value seen in `github-authentication-token-expiration` (ms), for the 14-day warning (row G4). */
  tokenExpiresAt: number | null = null;

  constructor(config: GitHubConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  get commitWebBase(): string {
    return `https://github.com/${this.config.owner}/${this.config.repo}/commit/`;
  }

  private async request(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown,
    opts: { allow404?: boolean } = {}): Promise<{ status: number; json: Json | Json[] | null }> {
    const url = `${this.config.apiBase}/repos/${this.config.owner}/${this.config.repo}${path}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': API_VERSION,
          'User-Agent': 'cleanconnect-agent-console',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error', // never follow a redirect with the token
      });
    } catch {
      throw new ConsoleError(502, 'github_unavailable');
    }
    const exp = parseTokenExpiry(res.headers.get('github-authentication-token-expiration'));
    if (exp !== null) this.tokenExpiresAt = exp;
    const text = await res.text().catch(() => '');
    let json: Json | Json[] | null = null;
    try { json = text ? (JSON.parse(text) as Json | Json[]) : null; } catch { json = null; }
    if (res.ok) return { status: res.status, json };
    if (res.status === 404 && opts.allow404) return { status: 404, json: null };
    throw mapError(res, method, path);
  }

  async getHeadSha(): Promise<string> {
    const { json } = await this.request('GET', `/git/ref/heads/${BRANCH}`);
    const sha = (json as Json | null)?.object && ((json as Json).object as Json).sha;
    if (typeof sha !== 'string' || !SHA.test(sha)) throw new ConsoleError(502, 'github_unavailable', { details: ['bad ref response'] });
    return sha;
  }

  async getCommit(sha: string): Promise<{ sha: string; treeSha: string; parents: string[]; message: string }> {
    if (!SHA.test(sha)) throw new ConsoleError(400, 'invalid_input');
    const { json } = await this.request('GET', `/git/commits/${sha}`);
    const j = (json ?? {}) as Json;
    const treeSha = (j.tree as Json | undefined)?.sha;
    const parents = Array.isArray(j.parents) ? j.parents.map((p) => (p as Json).sha).filter((s): s is string => typeof s === 'string') : [];
    if (typeof treeSha !== 'string' || typeof j.message !== 'string') throw new ConsoleError(502, 'github_unavailable', { details: ['bad commit response'] });
    return { sha, treeSha, parents, message: j.message };
  }

  /** A file at a commit, or null when the path does not exist there. A directory or symlink counts as a conflict. */
  async getFile(path: string, ref: string): Promise<RepoFile | null> {
    if (!SHA.test(ref)) throw new ConsoleError(400, 'invalid_input');
    if (/[?#]/.test(path) || path.startsWith('/') || path.split('/').some((s) => s === '' || s === '.' || s === '..')) {
      throw new ConsoleError(400, 'invalid_input');
    }
    const { status, json } = await this.request('GET', `/contents/${encodePathForUrl(path)}?ref=${ref}`, undefined, { allow404: true });
    if (status === 404) return null;
    if (Array.isArray(json) || !json || json.type !== 'file' || typeof json.sha !== 'string') {
      throw new ConsoleError(409, 'stale_proposal', { details: [`${path}: not a regular file on main`] });
    }
    const size = typeof json.size === 'number' ? json.size : 0;
    let text: string | null = null;
    if (json.encoding === 'base64' && typeof json.content === 'string') {
      const bytes = Buffer.from(json.content, 'base64');
      try {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        text = decoded.includes('\0') ? null : decoded;
      } catch { text = null; }
    }
    return { sha: json.sha, size, text };
  }

  /**
   * One directory on `ref` for the list_files tool (the same GET contents endpoint as getFile; row G2 is unchanged).
   * Returns null when the path does not exist or is a file. At most `limit` entries, as "path" or "path/" for dirs.
   */
  async listDir(path: string, ref: string, limit = 300): Promise<string[] | null> {
    if (!SHA.test(ref)) throw new ConsoleError(400, 'invalid_input');
    if (/[?#]/.test(path) || path.startsWith('/') || path.split('/').some((s) => s === '' || s === '.' || s === '..')) {
      throw new ConsoleError(400, 'invalid_input');
    }
    const { status, json } = await this.request('GET', `/contents/${encodePathForUrl(path)}?ref=${ref}`, undefined, { allow404: true });
    if (status === 404 || !Array.isArray(json)) return null;
    return json
      .filter((e) => typeof e.path === 'string' && (e.type === 'file' || e.type === 'dir'))
      .slice(0, limit)
      .map((e) => (e.type === 'dir' ? `${e.path as string}/` : (e.path as string)));
  }

  /** Looks for this proposal's trailer on main's first-parent chain (row C7: a retry after a lost response). */
  async findCommitForProposal(proposalId: string, headSha?: string, depth = 15): Promise<string | null> {
    let sha: string | undefined = headSha ?? (await this.getHeadSha());
    for (let i = 0; i < depth && sha; i++) {
      const c = await this.getCommit(sha);
      if (hasProposalTrailer(c.message, proposalId)) return sha;
      sha = c.parents[0];
    }
    return null;
  }

  /**
   * The atomic commit. Re-runs the path policy (commit-time check), the idempotency check and the stale-base check
   * on the current head before writing anything.
   */
  async commitProposal(input: { proposalId: string; userId: string; summary: string; files: readonly CommitFile[] }): Promise<CommitResult> {
    let entries;
    try {
      entries = toTreeEntries(input.files.map((f): ProposedFile => ({ path: f.path, action: f.action, content: f.action === 'delete' ? '' : f.content })));
    } catch (err) {
      if (err instanceof PathPolicyError) throw new ConsoleError(409, 'path_protected', { details: err.errors });
      throw err;
    }
    const message = buildCommitMessage(input.summary, input.proposalId, input.userId);
    for (let attempt = 0; attempt < 2; attempt++) {
      const head = await this.getHeadSha();
      const already = await this.findCommitForProposal(input.proposalId, head);
      if (already) return this.result(already, true);
      await this.assertNotStale(input.files, head);
      const headCommit = await this.getCommit(head);
      const tree = await this.request('POST', '/git/trees', { base_tree: headCommit.treeSha, tree: entries });
      const treeSha = (tree.json as Json | null)?.sha;
      if (typeof treeSha !== 'string') throw new ConsoleError(502, 'commit_failed');
      const commit = await this.request('POST', '/git/commits', { message, tree: treeSha, parents: [head] });
      const commitSha = (commit.json as Json | null)?.sha;
      if (typeof commitSha !== 'string' || !SHA.test(commitSha)) throw new ConsoleError(502, 'commit_failed');
      try {
        await this.request('PATCH', `/git/refs/heads/${BRANCH}`, { sha: commitSha, force: false });
        return this.result(commitSha, false);
      } catch (err) {
        // 422 "not a fast forward" (or 409): main moved between our read and our write. Retry once from the top.
        if (err instanceof ConsoleError && err.code === 'main_moved' && attempt === 0) continue;
        if (err instanceof ConsoleError && err.code === 'main_moved') throw new ConsoleError(409, 'stale_proposal', { details: ['main kept moving'] });
        throw err;
      }
    }
    throw new ConsoleError(409, 'stale_proposal');
  }

  /** Row C7 + docs/04 section 3.3: every target file must still be what the proposal was based on. */
  private async assertNotStale(files: readonly CommitFile[], head: string): Promise<void> {
    for (const f of files) {
      const current = await this.getFile(f.path, head);
      const now = current ? current.sha : null;
      if (now !== f.base_blob_sha) throw new ConsoleError(409, 'stale_proposal', { details: [`${f.path} changed on main`] });
    }
  }

  private result(commitSha: string, alreadyCommitted: boolean): CommitResult {
    return {
      commitSha,
      commitUrl: this.commitWebBase + commitSha,
      alreadyCommitted,
      tokenExpiresAt: this.tokenExpiresAt === null ? null : new Date(this.tokenExpiresAt).toISOString(),
    };
  }

  /**
   * Files that undo a console commit (docs/04 section 6, "Revert last agent commit"): for each path the agent changed,
   * the parent's version, or a delete when the path did not exist in the parent. `paths` come from the committed
   * proposal record. The result goes through the normal proposal and Approve flow (and the path policy) again.
   */
  async revertFiles(commitSha: string, paths: readonly string[]): Promise<{ baseSha: string; files: CommitFile[] }> {
    const commit = await this.getCommit(commitSha);
    const parent = commit.parents[0];
    if (!parent) throw new ConsoleError(409, 'invalid_transition', { details: ['commit has no parent'] });
    const head = await this.getHeadSha();
    const files: CommitFile[] = [];
    for (const path of paths) {
      if (checkPath(path) !== null) throw new ConsoleError(409, 'path_protected', { details: [path] });
      const before = await this.getFile(path, parent);
      const atHead = await this.getFile(path, head);
      if (before && before.text === null) throw new ConsoleError(409, 'invalid_transition', { details: [`${path}: binary or too large`] });
      if (!before && !atHead) continue; // nothing to undo
      files.push(before
        ? { path, action: atHead ? 'update' : 'create', content: before.text as string, base_blob_sha: atHead ? atHead.sha : null }
        : { path, action: 'delete', content: '', base_blob_sha: (atHead as RepoFile).sha });
    }
    return { baseSha: head, files };
  }
}

function mapError(res: Response, method: string, path: string): ConsoleError {
  const s = res.status;
  if (s === 401) return new ConsoleError(502, 'github_auth');
  const remaining = res.headers.get('x-ratelimit-remaining');
  const retryAfter = Number(res.headers.get('retry-after'));
  if (s === 429 || (s === 403 && (remaining === '0' || Number.isFinite(retryAfter) && retryAfter > 0))) {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const secs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter
      : Number.isFinite(reset) && reset > 0 ? Math.max(1, Math.ceil(reset - Date.now() / 1000)) : 60;
    return new ConsoleError(429, 'github_rate_limited', { retryAfterSeconds: Math.min(secs, 3600) });
  }
  if (s === 403) return new ConsoleError(502, 'github_auth'); // token lacks a permission or expired
  if (method === 'PATCH' && path.startsWith('/git/refs/') && (s === 422 || s === 409)) return new ConsoleError(409, 'main_moved');
  if (s === 404) return new ConsoleError(502, 'github_not_found');
  if (s === 409 || s === 422) return new ConsoleError(502, 'commit_failed');
  return new ConsoleError(502, 'github_unavailable');
}
