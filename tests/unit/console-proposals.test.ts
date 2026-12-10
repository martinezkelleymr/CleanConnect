// @vitest-environment node
// Proposal lifecycle (docs/04 sections 3.3 and 6; docs/06 rows P2, P8, C6, C7, C8). Memory Blobs store with ETags and
// Tessa's local GitHub mock: no real GitHub call.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  approveProposal, contentHash, getProposalView, lastCommitted, prepareProposal, rejectProposal, saveProposal,
  COMMIT_LEASE_MS, type Committer, type PrepareInput, type Proposal,
} from '../../netlify/functions/_lib/console/proposals';
import { GitHubClient, readGitHubConfig } from '../../netlify/functions/_lib/console/github';
import { ConsoleError, createMemoryStore } from '../../netlify/functions/_lib/console/common';
import type { AuditInput } from '../../netlify/functions/_lib/console/audit';
import { MOCK_TOKEN, start, type GithubMock } from '../mocks/github-api';

const UID = '11111111-2222-4333-8444-555555555555';
const SEED = { 'src/pages/home.ts': 'export const home = 1;\n', 'docs/notes.md': '# Notes\n', 'public/logo.png': '\u0000PNG' };
const T0 = Date.UTC(2026, 11, 10, 15);

let gh: GithubMock;
let github: GitHubClient;
beforeAll(async () => {
  gh = await start(0, { files: SEED });
  const r = readGitHubConfig({ GITHUB_TOKEN: MOCK_TOKEN, GITHUB_REPO: `${gh.owner}/${gh.repo}`, GITHUB_API_URL: gh.url, CC_TEST_MODE: '1', CONTEXT: 'dev' });
  if (!r.ok) throw new Error('config');
  github = new GitHubClient(r.config);
});
afterAll(async () => { await gh.close(); });

let store: ReturnType<typeof createMemoryStore>;
let events: AuditInput[];
const audit = async (e: AuditInput) => { events.push(e); };
beforeEach(() => { gh.reset(); store = createMemoryStore(); events = []; });

const input = (over: Partial<PrepareInput> = {}): PrepareInput => ({
  summary: 'Friendlier home copy',
  files: [
    { path: 'src/pages/home.ts', action: 'update', content: 'export const home = 2;\n' },
    { path: 'docs/new.md', action: 'create', content: '# New\n' },
  ],
  agent: 'pwa-mobile-expert', modelId: 'claude-opus-5-5', source: { kind: 'job', id: 'job-1' }, userId: UID, ...over,
});
async function saved(over: Partial<PrepareInput> = {}) {
  const prep = await prepareProposal(input(over), github, T0);
  if (!prep.ok) throw new Error(prep.errors.join('; '));
  return { ...(await saveProposal(store, prep, audit, T0)), proposal: prep.proposal };
}
async function code(p: Promise<unknown>): Promise<ConsoleError> {
  try { await p; } catch (e) { if (e instanceof ConsoleError) return e; throw e; }
  throw new Error('expected a ConsoleError');
}
const writes = () => gh.calls.filter((c) => c.method !== 'GET');

describe('prepare and save', () => {
  it('records base SHAs and a content hash, stores pending, and makes no GitHub write (row P2)', async () => {
    const { id, content_hash, proposal } = await saved();
    expect(proposal.base_sha).toBe(gh.head());
    expect(proposal.files[0]!.base_blob_sha).toMatch(/^[0-9a-f]{40}$/);
    expect(proposal.files[1]!.base_blob_sha).toBeNull();
    expect(content_hash).toBe(contentHash(proposal));
    expect(writes()).toHaveLength(0);
    const view = await getProposalView(store, id);
    expect(view.status).toBe('pending');
    expect(view.files.map((f) => [f.path, f.action, f.diff.added, f.diff.removed])).toEqual([
      ['src/pages/home.ts', 'update', 1, 1], ['docs/new.md', 'create', 1, 0],
    ]);
    expect(view.files[0]!.text).toContain('+export const home = 2;');
    expect(events.map((e) => e.event)).toEqual(['proposal_created']);
  });

  it('refuses actions that do not match main, no-op updates, binary files and protected paths', async () => {
    const bad = async (files: PrepareInput['files']) => {
      const r = await prepareProposal(input({ files }), github, T0);
      return r.ok ? [] : r.errors;
    };
    expect(await bad([{ path: 'docs/notes.md', action: 'create', content: 'x' }])).toEqual(['docs/notes.md: already exists on main; use update']);
    expect(await bad([{ path: 'docs/none.md', action: 'update', content: 'x' }])).toEqual(['docs/none.md: does not exist on main; use create']);
    expect(await bad([{ path: 'docs/notes.md', action: 'update', content: '# Notes\n' }])).toEqual(['docs/notes.md: no change']);
    expect((await bad([{ path: 'public/logo.png', action: 'update', content: 'x' }]))[0]).toMatch(/binary/);
    expect((await bad([{ path: 'netlify.toml', action: 'update', content: 'x' }])).length).toBeGreaterThan(0);
    expect(store.dump()).toEqual({});
  });

  it('row P8: records are write-once; a hash covers every reviewed field', async () => {
    const prep = await prepareProposal(input(), github, T0);
    if (!prep.ok) throw new Error('prep');
    await saveProposal(store, prep, null, T0);
    expect((await code(saveProposal(store, prep, null, T0))).code).toBe('invalid_transition');
    const p = prep.proposal;
    const h = contentHash(p);
    expect(contentHash({ ...p, summary: p.summary + '!' })).not.toBe(h);
    expect(contentHash({ ...p, base_sha: 'f'.repeat(40) })).not.toBe(h);
    expect(contentHash({ ...p, files: [{ ...p.files[0]!, content: 'x' }, p.files[1]!] })).not.toBe(h);
    expect(contentHash({ ...p, files: [{ ...p.files[0]!, path: 'src/pages/Home.ts' }, p.files[1]!] })).not.toBe(h);
  });

  it('unknown or malformed ids are 404 without touching other keys', async () => {
    expect((await code(getProposalView(store, '../p/x'))).status).toBe(404);
    expect((await code(getProposalView(store, '0f8a4b6e-1c2d-4e5f-8a9b-0c1d2e3f4a5b'))).status).toBe(404);
  });
});

describe('approve (rows C6, C7)', () => {
  it('commits once with the trailer and records committed', async () => {
    const { id, content_hash } = await saved();
    gh.reset();
    const r = await approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0);
    expect(r).toMatchObject({ commit_sha: gh.head(), already_committed: false });
    expect(gh.commitsCreated()).toBe(1);
    const view = await getProposalView(store, id);
    expect([view.status, view.commit_sha]).toEqual(['committed', r.commit_sha]);
    expect(events.map((e) => e.event)).toEqual(['proposal_created', 'approve', 'commit']);
    expect((await lastCommitted(store))?.proposal.id).toBe(id);
  });

  it('a hash that differs from what the human saw → 409 proposal_changed, no GitHub call', async () => {
    const { id } = await saved();
    gh.reset();
    for (const h of ['0'.repeat(64), undefined, 42]) {
      expect((await code(approveProposal(store, github, { id, contentHash: h, userId: UID }, audit, T0))).code).toBe('proposal_changed');
    }
    expect(gh.calls).toHaveLength(0);
    expect((await getProposalView(store, id)).status).toBe('pending');
  });

  it('a stored record edited behind our back no longer matches its own hash → 409, no GitHub call', async () => {
    const { id, content_hash } = await saved();
    const p = store.dump()[`p/${id}`] as Proposal;
    await store.setJSON(`p/${id}`, { ...p, files: [{ ...p.files[0]!, content: 'export const pwned = 1;\n' }, p.files[1]!] });
    gh.reset();
    expect((await code(approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0))).code).toBe('proposal_changed');
    expect(gh.calls).toHaveLength(0);
  });

  it('five parallel Approves → exactly one commit and one ref update; the rest get already_committed', async () => {
    const { id, content_hash } = await saved();
    gh.reset();
    const results = await Promise.allSettled(Array.from({ length: 5 }, () =>
      approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect((r.reason as ConsoleError).code).toBe('already_committed');
    expect(gh.commitsCreated()).toBe(1);
    expect(gh.refUpdates()).toBe(1);
    // After it lands, another Approve returns the same SHA without calling GitHub.
    gh.reset();
    const again = await code(approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0));
    expect(again.code).toBe('already_committed');
    expect(again.data).toMatchObject({ commit_sha: (await getProposalView(store, id)).commit_sha });
    expect(gh.calls).toHaveLength(0);
  });

  it('a crash after the ref update is healed: the retry finds the trailer and does not commit twice', async () => {
    const { id, content_hash } = await saved();
    const crashing: Committer = {
      async commitProposal(i) { await github.commitProposal(i); throw new ConsoleError(502, 'github_unavailable'); },
    };
    expect((await code(approveProposal(store, crashing, { id, contentHash: content_hash, userId: UID }, audit, T0))).code).toBe('github_unavailable');
    expect((await getProposalView(store, id)).status).toBe('pending');
    const r = await approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0 + 1000);
    expect(r.already_committed).toBe(true);
    expect(r.commit_sha).toBe(gh.head());
    expect(gh.commitsCreated()).toBe(1);
    expect(events.filter((e) => e.event === 'commit').at(-1)?.code).toBe('recovered');
  });

  it('a live `committing` claim blocks; an abandoned one (older than the lease) is taken over', async () => {
    const { id, content_hash } = await saved();
    const meta = await store.getWithMetadata(`s/${id}`, { type: 'json', consistency: 'strong' });
    await store.setJSON(`s/${id}`, { status: 'committing', updated_at: new Date(T0).toISOString(), committing_since: new Date(T0).toISOString() }, { onlyIfMatch: meta!.etag! });
    gh.reset();
    expect((await code(approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0 + 1000))).code).toBe('already_committed');
    expect(gh.calls).toHaveLength(0);
    const r = await approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0 + COMMIT_LEASE_MS + 1);
    expect(r.already_committed).toBe(false);
    expect(gh.commitsCreated()).toBe(1);
  });

  it('main changed a target file → stale (terminal), never committed, never approvable again', async () => {
    const { id, content_hash } = await saved();
    gh.pushExternal({ 'src/pages/home.ts': 'export const home = 7;\n' });
    expect((await code(approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0))).code).toBe('stale_proposal');
    expect((await getProposalView(store, id)).status).toBe('stale');
    expect((await code(approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0))).code).toBe('invalid_transition');
    expect(gh.commitsCreated()).toBe(0);
    expect(events.map((e) => e.event)).toContain('stale_proposal');
  });

  it('a transient GitHub error puts the proposal back to pending so it can be approved again', async () => {
    const { id, content_hash } = await saved();
    gh.inject({ match: '/git/ref/heads/main', status: 500, body: { message: 'boom' } });
    expect((await code(approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0))).code).toBe('github_unavailable');
    expect((await getProposalView(store, id)).status).toBe('pending');
    expect(events.at(-1)).toMatchObject({ event: 'approve_failed', code: 'github_unavailable' });
  });
});

describe('reject (row C8)', () => {
  it('pending → rejected once; a rejected proposal can never be approved; the reason is cleaned', async () => {
    const { id, content_hash } = await saved();
    expect(await rejectProposal(store, { id, userId: UID, reason: 'no\u0000thanks '.repeat(100) }, audit, T0)).toEqual({ status: 'rejected' });
    const s = store.dump()[`s/${id}`] as { reason: string };
    expect(s.reason.length).toBeLessThanOrEqual(500);
    expect(s.reason).not.toContain('\u0000');
    expect((await code(rejectProposal(store, { id, userId: UID }, audit, T0))).code).toBe('invalid_transition');
    gh.reset();
    expect((await code(approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0))).code).toBe('invalid_transition');
    expect(gh.calls).toHaveLength(0);
  });

  it('a committed proposal cannot be rejected', async () => {
    const { id, content_hash } = await saved();
    await approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, audit, T0);
    expect((await code(rejectProposal(store, { id, userId: UID }, audit, T0))).code).toBe('already_committed');
  });
});
