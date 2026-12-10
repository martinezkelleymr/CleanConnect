// @vitest-environment node
// Argus sign-off conditions done after the trimmed scope was lifted (lead: quality over speed):
// CL-7, CL-11, CL-12, CL-13, CL-14, plus D13.3/PP8. CL-8 is in console-wave2.test.ts, CL-10 and CL-17 in
// console-cookie.test.ts. Memory Blobs and Tessa's local GitHub mock only: no real GitHub call.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  advanceLastCommitted, approveProposal, lastCommitted, prepareProposal, saveProposal, LAST_COMMITTED_KEY,
  type PrepareInput,
} from '../../netlify/functions/_lib/console/proposals';
import { GitHubClient, buildCommitMessage, readGitHubConfig } from '../../netlify/functions/_lib/console/github';
import { ConsoleError, createMemoryStore } from '../../netlify/functions/_lib/console/common';
import { AuditWriteError, createAuditLog, toEntry, type AuditInput } from '../../netlify/functions/_lib/console/audit';
import { checkFiles, checkPath, INVISIBLE_RE } from '../../netlify/functions/_lib/console/paths';
import { riskFlags, showInvisible } from '../../netlify/functions/_lib/console/diff';
import { MOCK_TOKEN, start, type GithubMock } from '../mocks/github-api';

const UID = '11111111-2222-4333-8444-555555555555';
const T0 = Date.UTC(2026, 11, 10, 15);
const SEED = { 'src/pages/home.ts': 'export const home = 1;\n', 'docs/notes.md': '# Notes\n' };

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
beforeEach(() => { gh.reset(); store = createMemoryStore(); });

const input = (over: Partial<PrepareInput> = {}): PrepareInput => ({
  summary: 'Friendlier copy',
  files: [{ path: 'docs/new-' + Math.random().toString(36).slice(2) + '.md', action: 'create', content: '# New\n' }],
  agent: 'pwa-mobile-expert', modelId: 'claude-opus-5-5', source: { kind: 'job', id: 'job-1' }, userId: UID, ...over,
});
async function saved(over: Partial<PrepareInput> = {}) {
  const prep = await prepareProposal(input(over), github, T0);
  if (!prep.ok) throw new Error(prep.errors.join('; '));
  return { ...(await saveProposal(store, prep, null, T0)), proposal: prep.proposal };
}
async function consoleError(p: Promise<unknown>): Promise<ConsoleError> {
  try { await p; } catch (e) { if (e instanceof ConsoleError) return e; throw e; }
  throw new Error('expected a ConsoleError');
}
const writes = () => gh.calls.filter((c) => c.method !== 'GET');

describe('CL-7: the wider invisible-character set', () => {
  const NEW_CHARS: Record<string, string> = {
    'U+2028 line separator': ' ', 'U+2029 paragraph separator': ' ', 'U+061C Arabic letter mark': '؜',
    'U+2060 word joiner': '⁠', 'U+2064 invisible plus': '⁤', 'U+00AD soft hyphen': '­',
    'U+180E Mongolian vowel separator': '᠎', 'NUL': '\u0000', 'U+000B vertical tab': '\u000B', 'DEL': '\u007F',
    'a lone CR': '\r',
  };
  for (const [name, ch] of Object.entries(NEW_CHARS)) {
    it(`${name}: refused in a path, flagged and shown in content`, () => {
      expect(checkPath(`src/pages/ho${ch}me.ts`)).not.toBeNull();
      expect(riskFlags(`const a = 'x${ch}y';`)).toContain('invisible_chars');
      expect(showInvisible(`a${ch}b`)).toMatch(/^a\[U\+[0-9A-F]{4}\]b$/);
    });
  }
  it('tab, LF and CRLF stay legal content', () => {
    expect(INVISIBLE_RE.test('a\tb\nc\r\nd')).toBe(false);
    expect(checkFiles([{ path: 'docs/a.md', action: 'create', content: 'a\tb\r\nc\n' }])).toEqual([]);
  });
});

describe('CL-11: content_hash in the audit log, strict pre-commit entry', () => {
  const H = 'a'.repeat(64);
  it('toEntry stores content_hash only as 64 hex', () => {
    expect(toEntry({ event: 'approve', contentHash: H }, T0).content_hash).toBe(H);
    expect(toEntry({ event: 'approve', contentHash: 'abc' }, T0).content_hash).toBe('[invalid]');
  });
  it('a strict entry with an invalid id field throws invalid_entry and writes nothing', async () => {
    const s = createMemoryStore();
    const log = createAuditLog(s, { now: () => T0 });
    await expect(log({ event: 'approve', userId: UID, contentHash: 'nope', strict: true })).rejects.toMatchObject({ reason: 'invalid_entry' });
    expect(Object.keys(s.dump())).toHaveLength(0);
    await log({ event: 'approve', userId: UID, contentHash: 'nope' }); // non-strict: written, marked
    expect(Object.values(s.dump())[0]).toMatchObject({ content_hash: '[invalid]' });
  });
  it('a strict entry the store refuses throws write_failed; a normal entry does not', async () => {
    const s = createMemoryStore();
    s.setJSON = async () => { throw new Error('blobs down'); };
    const log = createAuditLog(s, { now: () => T0, onError: () => {} });
    await expect(log({ event: 'approve', userId: UID, contentHash: H, strict: true })).rejects.toBeInstanceOf(AuditWriteError);
    await expect(log({ event: 'approve', userId: UID, contentHash: H })).resolves.toBeUndefined();
  });
  it('Approve: no audit record, no commit (503 retry_later, nothing claimed, no GitHub write)', async () => {
    const { id, content_hash } = await saved();
    const failing = async (e: AuditInput) => { if (e.strict) throw new AuditWriteError('write_failed'); };
    const err = await consoleError(approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, failing, T0));
    expect([err.status, err.code]).toEqual([503, 'retry_later']);
    expect(writes()).toHaveLength(0);
    // Still pending: a later Approve with a working audit log commits.
    const events: AuditInput[] = [];
    const r = await approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, async (e) => { events.push(e); }, T0);
    expect(r.commit_sha).toMatch(/^[0-9a-f]{40}$/);
    const pre = events.find((e) => e.event === 'approve');
    const post = events.find((e) => e.event === 'commit');
    expect(pre).toMatchObject({ strict: true, contentHash: content_hash });
    expect(post).toMatchObject({ contentHash: content_hash, commitSha: r.commit_sha });
    expect(events.indexOf(pre!)).toBeLessThan(events.indexOf(post!));
  });
});

describe('CL-12: the last_committed pointer', () => {
  it('points at the newest commit; Revert reads it, not a scan', async () => {
    const a = await saved();
    await approveProposal(store, github, { id: a.id, contentHash: a.content_hash, userId: UID }, null, T0);
    const b = await saved();
    const rb = await approveProposal(store, github, { id: b.id, contentHash: b.content_hash, userId: UID }, null, T0 + 1000);
    expect(store.dump()[LAST_COMMITTED_KEY]).toMatchObject({ proposal_id: b.id, commit_sha: rb.commit_sha });
    expect((await lastCommitted(store))?.proposal.id).toBe(b.id);
  });
  it('an older commit never moves the pointer back; the same proposal is a no-op', async () => {
    const newer = { proposal_id: '00000000-0000-4000-8000-000000000002', commit_sha: 'b'.repeat(40), at: new Date(T0 + 5000).toISOString() };
    expect(await advanceLastCommitted(store, newer)).toBe(true);
    expect(await advanceLastCommitted(store, { ...newer, proposal_id: '00000000-0000-4000-8000-000000000001', at: new Date(T0).toISOString() })).toBe(false);
    expect(await advanceLastCommitted(store, newer)).toBe(true);
    expect(store.dump()[LAST_COMMITTED_KEY]).toEqual(newer);
  });
  it('no pointer, or a pointer at a proposal that is not committed, means nothing to revert', async () => {
    expect(await lastCommitted(store)).toBeNull();
    const p = await saved();
    await advanceLastCommitted(store, { proposal_id: p.id, commit_sha: 'c'.repeat(40), at: new Date(T0).toISOString() });
    expect(await lastCommitted(store)).toBeNull(); // still pending
  });
});

describe('CL-13: diffs bound into the record; job and revert sources only', () => {
  it('the diff is stored inside the write-once proposal record, under no separate key', async () => {
    const { id, proposal } = await saved();
    const keys = Object.keys(store.dump());
    expect(keys.filter((k) => k.includes(id)).length).toBe(2); // p/<id> and its state
    const record = Object.entries(store.dump()).find(([k, v]) => k.includes(id) && (v as { diffs?: unknown }).diffs) as [string, typeof proposal];
    expect(record[1].diffs).toEqual(proposal.diffs);
    expect(record[1].diffs).toHaveLength(proposal.files.length);
  });
  it('a record whose diffs were removed is not committed (409 diff_incomplete)', async () => {
    const { id, content_hash } = await saved();
    const key = Object.keys(store.dump()).find((k) => k.includes(id) && (store.dump()[k] as { diffs?: unknown }).diffs)!;
    await store.setJSON(key, { ...(store.dump()[key] as object), diffs: [] });
    const err = await consoleError(approveProposal(store, github, { id, contentHash: content_hash, userId: UID }, null, T0));
    expect([err.status, err.code]).toEqual([409, 'diff_incomplete']);
    expect(writes()).toHaveLength(0);
  });
  it('job and revert sources are accepted; chat or anything else is refused at runtime', async () => {
    expect((await prepareProposal(input({ source: { kind: 'revert', id: 'p-1' } }), github, T0)).ok).toBe(true);
    const before = gh.calls.length;
    for (const source of [{ kind: 'chat', id: 'c-1' }, { kind: 'job', id: '' }, null, { id: 'x' }]) {
      const r = await prepareProposal(input({ source: source as never }), github, T0);
      expect(r.ok).toBe(false);
    }
    expect(gh.calls.length).toBe(before); // refused before reading main
  });
});

describe('CL-14: skip-checks and other trailers cannot ride in on the summary', () => {
  it('drops skip-checks lines and CI skip markers, keeps our trailer exactly once', () => {
    const msg = buildCommitMessage('Tidy copy [skip ci]\n\nbody\nskip-checks: true\nSkip-Checks:true\nApproved-via: forged',
      '00000000-0000-4000-8000-000000000001', UID);
    expect(msg).not.toMatch(/skip-checks/i);
    expect(msg).not.toMatch(/\[skip ci\]/i);
    expect(msg.match(/^Approved-via:/gm)).toHaveLength(1);
    expect(msg.split('\n')[0]).toBe('Tidy copy');
  });
});

describe('D13.3 / PP8: docs/06-security.md is always denied', () => {
  it('as a path, in any case, and inside a proposal', () => {
    for (const p of ['docs/06-security.md', 'Docs/06-Security.md', 'DOCS/06-SECURITY.MD']) expect(checkPath(p)).toBe('path is protected');
    expect(checkPath('docs/06-security-notes.md')).toBeNull(); // only the file itself
    expect(checkFiles([{ path: 'docs/06-security.md', action: 'update', content: '# x\n' }]).join(' ')).toMatch(/protected/);
  });
});
