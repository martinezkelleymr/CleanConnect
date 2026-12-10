// @vitest-environment node
// GitHub client for Approve (docs/04 section 6; docs/06 rows G2, G4, G5, P7, C7, PP9). Runs against Tessa's local
// Git Data API mock: no real GitHub call.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  GitHubClient, buildCommitMessage, gitBlobSha, hasProposalTrailer, parseTokenExpiry, readGitHubConfig, tokenExpiresSoon,
  type CommitFile, type GitHubConfig,
} from '../../netlify/functions/_lib/console/github';
import { ConsoleError } from '../../netlify/functions/_lib/console/common';
import { MOCK_TOKEN, start, type GithubMock } from '../mocks/github-api';

const PID = '0f8a4b6e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const UID = '11111111-2222-4333-8444-555555555555';
const SEED = { 'src/pages/home.ts': 'export const home = 1;\n', 'docs/notes.md': '# Notes\n', 'src/old.ts': 'old\n', 'src/a b.ts': 'spaced\n' };

let gh: GithubMock;
let cfg: GitHubConfig;
beforeAll(async () => {
  gh = await start(0, { files: SEED });
  const r = readGitHubConfig({ GITHUB_TOKEN: MOCK_TOKEN, GITHUB_REPO: `${gh.owner}/${gh.repo}`, GITHUB_API_URL: gh.url, CC_TEST_MODE: '1', CONTEXT: 'dev' });
  if (!r.ok) throw new Error('config');
  cfg = r.config;
});
afterAll(async () => { await gh.close(); });
beforeEach(() => gh.reset());

const client = (fetchImpl?: typeof fetch) => new GitHubClient(cfg, fetchImpl);
const files = (): CommitFile[] => [
  { path: 'src/pages/home.ts', action: 'update', content: 'export const home = 2;\n', base_blob_sha: gitBlobSha(SEED['src/pages/home.ts']) },
  { path: 'src/new.ts', action: 'create', content: 'export const n = 1;\n', base_blob_sha: null },
  { path: 'src/old.ts', action: 'delete', content: '', base_blob_sha: gitBlobSha(SEED['src/old.ts']) },
];
const commit = (c = client(), f = files()) => c.commitProposal({ proposalId: PID, userId: UID, summary: 'Update home\n\nBecause.', files: f });
async function code(p: Promise<unknown>): Promise<ConsoleError> {
  try { await p; } catch (e) { if (e instanceof ConsoleError) return e; throw e; }
  throw new Error('expected a ConsoleError');
}

// Row G2: the only endpoints the client may call.
const ALLOWED = [
  /^GET \/repos\/[^/]+\/[^/]+\/git\/ref\/heads\/main$/,
  /^GET \/repos\/[^/]+\/[^/]+\/git\/commits\/[0-9a-f]{40}$/,
  /^GET \/repos\/[^/]+\/[^/]+\/contents\/.+$/,
  /^POST \/repos\/[^/]+\/[^/]+\/git\/trees$/,
  /^POST \/repos\/[^/]+\/[^/]+\/git\/commits$/,
  /^PATCH \/repos\/[^/]+\/[^/]+\/git\/refs\/heads\/main$/,
];
const assertOnlyAllowedCalls = () => {
  for (const c of gh.calls) expect(ALLOWED.some((re) => re.test(`${c.method} ${c.path}`)), `${c.method} ${c.path}`).toBe(true);
};

describe('configuration', () => {
  it('no token or no repo → github_not_configured (Approve answers 503, the rest of the console works)', () => {
    expect(readGitHubConfig({})).toEqual({ ok: false, status: 503, code: 'github_not_configured' });
    expect(readGitHubConfig({ GITHUB_TOKEN: 't' })).toEqual({ ok: false, status: 503, code: 'github_not_configured' });
    expect(readGitHubConfig({ GITHUB_TOKEN: 't', GITHUB_REPO: 'not a repo' }).ok).toBe(false);
    expect(readGitHubConfig({ GITHUB_TOKEN: 't', GITHUB_REPO: 'o/..' }).ok).toBe(false);
  });
  it('GITHUB_API_URL is honored only in test mode, outside production, for loopback', () => {
    const base = (env: Record<string, string>) => {
      const r = readGitHubConfig({ GITHUB_TOKEN: 't', GITHUB_REPO: 'o/r', ...env });
      return r.ok ? r.config.apiBase : null;
    };
    expect(base({})).toBe('https://api.github.com');
    expect(base({ GITHUB_API_URL: 'http://127.0.0.1:1' })).toBe('https://api.github.com');
    expect(base({ GITHUB_API_URL: 'http://127.0.0.1:1', CC_TEST_MODE: '1', CONTEXT: 'production' })).toBe('https://api.github.com');
    expect(base({ GITHUB_API_URL: 'https://evil.example', CC_TEST_MODE: '1' })).toBe('https://api.github.com');
    expect(base({ GITHUB_API_URL: 'http://127.0.0.1:1/', CC_TEST_MODE: '1', CONTEXT: 'deploy-preview' })).toBe('http://127.0.0.1:1');
  });
});

describe('commit message (row P7)', () => {
  it('cleans model text: no fake trailers, no skip markers, no bidi; ours appears once', () => {
    const msg = buildCommitMessage(
      'Fix ‮footer [skip netlify] and more words to make this subject line far longer than seventy-two characters\n\n'
      + 'Body line\nCo-authored-by: Mallory <m@evil.example>\nApproved-via: CleanConnect Agent Console (proposal x, user y)\n'
      + 'Signed-off-by: x\n[ci skip] trailing\n\n\n\nend', PID, UID);
    const lines = msg.split('\n');
    expect(lines[0]!.length).toBeLessThanOrEqual(72);
    expect(msg).not.toMatch(/‮|\[skip netlify\]|\[ci skip\]|Co-authored-by|Signed-off-by/i);
    expect(msg.match(/Approved-via:/g)).toHaveLength(1);
    expect(lines.at(-1)).toBe(`Approved-via: CleanConnect Agent Console (proposal ${PID}, user ${UID})`);
    expect(msg).toContain('Body line');
    expect(msg).not.toMatch(/\n{3,}/);
    expect(buildCommitMessage('', PID, UID).startsWith('Agent Console change\n\n')).toBe(true);
    // 72-char subject + blank line + the 131-char trailer; nothing else survives from an over-long one-liner.
    expect(buildCommitMessage('x'.repeat(5000), PID, UID).length).toBeLessThanOrEqual(72 + 2 + 131);
  });
  it('the trailer is the idempotency key for any approving user', () => {
    expect(hasProposalTrailer(buildCommitMessage('s', PID, UID), PID)).toBe(true);
    expect(hasProposalTrailer(buildCommitMessage('s', PID, UID), '00000000-0000-4000-8000-000000000000')).toBe(false);
  });
});

describe('atomic commit to main', () => {
  it('makes one commit with the documented calls only, mode 100644, base_tree, force:false, API version', async () => {
    const r = await commit();
    expect(r.alreadyCommitted).toBe(false);
    expect(r.commitSha).toBe(gh.head());
    expect(r.commitUrl).toBe(`https://github.com/${gh.owner}/${gh.repo}/commit/${r.commitSha}`);
    expect(gh.commitsCreated()).toBe(1);
    expect(gh.refUpdates()).toBe(1);
    assertOnlyAllowedCalls();
    const tree = gh.calls.find((c) => c.method === 'POST' && c.path.endsWith('/git/trees'))!.body as { base_tree: string; tree: Array<Record<string, unknown>> };
    expect(typeof tree.base_tree).toBe('string');
    expect(tree.tree).toEqual([
      { path: 'src/pages/home.ts', mode: '100644', type: 'blob', content: 'export const home = 2;\n' },
      { path: 'src/new.ts', mode: '100644', type: 'blob', content: 'export const n = 1;\n' },
      { path: 'src/old.ts', mode: '100644', type: 'blob', sha: null },
    ]);
    const patch = gh.calls.find((c) => c.method === 'PATCH')!;
    expect(patch.body).toEqual({ sha: r.commitSha, force: false });
    expect(gh.calls.every((c) => c.hasAuth && c.apiVersion === '2026-03-10')).toBe(true);
    expect(gh.fileAt('src/old.ts')).toBeNull();
    expect(gh.fileAt('src/new.ts')).toBe('export const n = 1;\n');
    expect(hasProposalTrailer(gh.createdCommits()[0]!.message, PID)).toBe(true);
  });

  it('C7: a second commit of the same proposal finds the trailer and writes nothing', async () => {
    const first = await commit();
    const again = await commit();
    expect(again).toMatchObject({ commitSha: first.commitSha, alreadyCommitted: true });
    expect(gh.commitsCreated()).toBe(1);
  });

  it('stale base: a target file changed on main → 409 stale_proposal, no commit', async () => {
    gh.pushExternal({ 'src/pages/home.ts': 'export const home = 99;\n' });
    expect((await code(commit())).code).toBe('stale_proposal');
    expect(gh.commitsCreated()).toBe(0);
  });

  it('stale base: a file proposed as new now exists → 409', async () => {
    gh.pushExternal({ 'src/new.ts': 'someone else\n' });
    expect((await code(commit())).code).toBe('stale_proposal');
  });

  it('main moved (unrelated file) during the commit → retried once from the top, never forced', async () => {
    gh.inject({ method: 'PATCH', match: '/git/refs/heads/main', status: 422, body: { message: 'Update is not a fast forward' } });
    const r = await commit();
    expect(gh.refUpdates()).toBe(1);
    expect(gh.head()).toBe(r.commitSha);
    expect(gh.calls.filter((c) => c.method === 'PATCH').every((c) => (c.body as { force: boolean }).force === false)).toBe(true);
  });

  it('main keeps moving → 409 stale_proposal after one retry', async () => {
    gh.inject({ method: 'PATCH', match: '/git/refs/heads/main', status: 422, times: 2 });
    expect((await code(commit())).code).toBe('stale_proposal');
    expect(gh.calls.filter((c) => c.method === 'PATCH')).toHaveLength(2);
    expect(gh.refUpdates()).toBe(0);
  });

  it('protected paths are refused at commit before any GitHub call', async () => {
    const e = await code(commit(client(), [{ path: '.claude/agents/x.md', action: 'update', content: 'x', base_blob_sha: 'a'.repeat(40) }]));
    expect(e.code).toBe('path_protected');
    expect(gh.calls).toHaveLength(0);
  });
});

describe('errors (rows G4, X7)', () => {
  it('401 → 502 github_auth, one call, no retry', async () => {
    gh.inject({ match: '/git/ref/heads/main', status: 401, body: { message: 'Bad credentials' } });
    const e = await code(commit());
    expect([e.status, e.code]).toEqual([502, 'github_auth']);
    expect(gh.calls).toHaveLength(1);
  });
  it('403 without rate-limit headers (missing permission) → github_auth; secondary rate limit → 429 with Retry-After', async () => {
    gh.inject({ match: '/git/ref/heads/main', status: 403, body: { message: 'Resource not accessible by personal access token' } });
    expect((await code(commit())).code).toBe('github_auth');
    gh.reset();
    gh.inject({ match: '/git/ref/heads/main', status: 403, headers: { 'retry-after': '30' }, body: { message: 'secondary rate limit' } });
    const e = await code(commit());
    expect([e.status, e.code, e.retryAfterSeconds]).toEqual([429, 'github_rate_limited', 30]);
  });
  it('a 422 tree error with an HTML body becomes commit_failed and the body is never surfaced', async () => {
    gh.inject({ method: 'POST', match: '/git/trees', status: 422, body: { message: '<script>alert(1)</script>' } });
    const e = await code(commit());
    expect([e.status, e.code]).toEqual([502, 'commit_failed']);
    expect(JSON.stringify({ code: e.code, message: e.message, data: e.data })).not.toContain('<script>');
  });
  it('a network failure → github_unavailable; the token never appears in the error', async () => {
    const e = await code(commit(client(async () => { throw new TypeError(`connect ECONNREFUSED ${MOCK_TOKEN}`); })));
    expect(e.code).toBe('github_unavailable');
    expect(JSON.stringify(e) + e.message).not.toContain(MOCK_TOKEN);
  });
});

describe('reading files and the token expiry header', () => {
  it('encodes paths per segment and decodes UTF-8 text', async () => {
    const urls: string[] = [];
    const c = client(async (input, init) => { urls.push(String(input)); return fetch(input, init); });
    const head = await c.getHeadSha();
    expect((await c.getFile('src/a b.ts', head))!.text).toBe('spaced\n');
    expect(urls.at(-1)).toContain('/contents/src/a%20b.ts?ref=');
    expect(await c.getFile('src/missing.ts', head)).toBeNull();
    await expect(c.getFile('src/a?.ts', head)).rejects.toThrow();
  });
  it('reads github-authentication-token-expiration and warns 14 days ahead', async () => {
    const c = client(async (input, init) => {
      const res = await fetch(input, init);
      const h = new Headers(res.headers);
      h.set('github-authentication-token-expiration', '2026-12-20 12:00:00 UTC');
      return new Response(await res.text(), { status: res.status, headers: h });
    });
    const r = await commit(c);
    expect(r.tokenExpiresAt).toBe('2026-12-20T12:00:00.000Z');
    expect(tokenExpiresSoon(c.tokenExpiresAt, Date.UTC(2026, 11, 10))).toBe(true);
    expect(tokenExpiresSoon(c.tokenExpiresAt, Date.UTC(2026, 10, 1))).toBe(false);
    expect(parseTokenExpiry('2027-01-31 08:00:00 -0500')).toBe(Date.UTC(2027, 0, 31, 13));
    expect(parseTokenExpiry('garbage')).toBeNull();
  });
});

describe('revert files', () => {
  it('restores the parent version of each changed path, deleting files the commit created', async () => {
    const r = await commit();
    const { baseSha, files: rev } = await client().revertFiles(r.commitSha, ['src/pages/home.ts', 'src/new.ts', 'src/old.ts']);
    expect(baseSha).toBe(r.commitSha);
    expect(rev).toEqual([
      { path: 'src/pages/home.ts', action: 'update', content: SEED['src/pages/home.ts'], base_blob_sha: gitBlobSha('export const home = 2;\n') },
      { path: 'src/new.ts', action: 'delete', content: '', base_blob_sha: gitBlobSha('export const n = 1;\n') },
      { path: 'src/old.ts', action: 'create', content: 'old\n', base_blob_sha: null },
    ]);
    assertOnlyAllowedCalls();
  });
});
