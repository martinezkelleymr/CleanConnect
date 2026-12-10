// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { start, MOCK_TOKEN, gitBlobSha, type GithubMock } from '../mocks/github-api';

// Self-tests of the GitHub Git Data API mock the Approve E2E relies on. The mock must behave like GitHub on the
// points the console depends on: auth, the 6-step atomic commit, and 422 on a non-fast-forward ref update.
let gh: GithubMock;
beforeEach(async () => { gh = await start(0, { files: { 'src/a.ts': 'one\n', 'docs/x.md': 'doc\n' } }); });
afterEach(async () => { await gh.close(); });

const H = { authorization: `Bearer ${MOCK_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2026-03-10', 'content-type': 'application/json' };
const base = () => `${gh.url}/repos/${gh.owner}/${gh.repo}`;
const get = (p: string, headers = H) => fetch(base() + p, { headers });
const send = (method: string, p: string, body: unknown, headers = H) => fetch(base() + p, { method, headers, body: JSON.stringify(body) });

/** The console's sequence, steps 1 to 6 of docs/04 section 6. */
async function commitOnce(files: Array<{ path: string; content?: string; del?: boolean }>, message = 'Add things\n\nApproved-via: test', expectHead?: string) {
  const ref = await (await get('/git/ref/heads/main')).json() as { object: { sha: string } };
  const head = expectHead ?? ref.object.sha;
  const commit = await (await get(`/git/commits/${head}`)).json() as { tree: { sha: string } };
  const tree = await (await send('POST', '/git/trees', {
    base_tree: commit.tree.sha,
    tree: files.map((f) => (f.del ? { path: f.path, mode: '100644', type: 'blob', sha: null } : { path: f.path, mode: '100644', type: 'blob', content: f.content })),
  })).json() as { sha: string };
  const c = await (await send('POST', '/git/commits', { message, tree: tree.sha, parents: [head] })).json() as { sha: string };
  const patch = await send('PATCH', '/git/refs/heads/main', { sha: c.sha, force: false });
  return { head, commitSha: c.sha, patch };
}

describe('github mock: reads', () => {
  it('GET ref returns the head, GET commit returns its tree', async () => {
    const r = await get('/git/ref/heads/main');
    expect(r.status).toBe(200);
    const j = await r.json() as { ref: string; object: { sha: string; type: string } };
    expect(j.ref).toBe('refs/heads/main');
    expect(j.object).toEqual({ sha: gh.head(), type: 'commit' });
    const c = await (await get(`/git/commits/${gh.head()}`)).json() as { sha: string; tree: { sha: string } };
    expect(c.sha).toBe(gh.head());
    expect(c.tree.sha).toMatch(/^[0-9a-f]{40}$/);
  });
  it('unknown branch and unknown commit are 404', async () => {
    expect((await get('/git/ref/heads/other')).status).toBe(404);
    expect((await get('/git/commits/' + 'a'.repeat(40))).status).toBe(404);
  });
  it('contents returns the git blob sha used for the stale-base check', async () => {
    const j = await (await get('/contents/src/a.ts?ref=main')).json() as { sha: string };
    expect(j.sha).toBe(gitBlobSha('one\n'));
    expect(gh.blobShaAt('src/a.ts')).toBe(j.sha);
    expect((await get('/contents/nope.ts')).status).toBe(404);
  });
  it('git blob sha equals `git hash-object` for a known value', () => {
    expect(gitBlobSha('')).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'); // the empty blob
    expect(gitBlobSha('hello\n')).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });
});

describe('github mock: auth and headers', () => {
  it('no token, a Basic header and a wrong token are all 401, and are recorded without the secret', async () => {
    expect((await fetch(base() + '/git/ref/heads/main')).status).toBe(401);
    expect((await get('/git/ref/heads/main', { ...H, authorization: 'Basic abc' })).status).toBe(401);
    expect((await get('/git/ref/heads/main', { ...H, authorization: 'Bearer wrong' })).status).toBe(401);
    expect(gh.calls.map((c) => c.status)).toEqual([401, 401, 401]);
    expect(JSON.stringify(gh.calls)).not.toContain('wrong');
    expect(gh.calls[0].hasAuth).toBe(false);
  });
  it('records the API version and accept headers', async () => {
    await get('/git/ref/heads/main');
    expect(gh.calls[0]).toMatchObject({ method: 'GET', hasAuth: true, apiVersion: '2026-03-10', accept: 'application/vnd.github+json', status: 200 });
  });
  it('a path for another repository is 404', async () => {
    expect((await fetch(`${gh.url}/repos/someone/else/git/ref/heads/main`, { headers: H })).status).toBe(404);
  });
});

describe('github mock: the atomic commit', () => {
  it('six calls make one commit, fast-forward the ref and change only the listed files', async () => {
    const before = gh.head();
    const out = await commitOnce([{ path: 'src/b.ts', content: 'two\n' }, { path: 'src/a.ts', content: 'changed\n' }, { path: 'docs/x.md', del: true }]);
    expect(out.patch.status).toBe(200);
    expect(gh.head()).toBe(out.commitSha);
    expect(gh.head()).not.toBe(before);
    expect(gh.filesAtHead()).toEqual({ 'src/a.ts': 'changed\n', 'src/b.ts': 'two\n' });
    expect(gh.commitsCreated()).toBe(1);
    expect(gh.refUpdates()).toBe(1);
    expect(gh.createdCommits()[0]).toMatchObject({ parents: [before], message: expect.stringContaining('Approved-via') });
    expect(gh.calls.map((c) => `${c.method} ${c.path.replace(/[0-9a-f]{40}/, ':sha').replace(`/repos/${gh.owner}/${gh.repo}`, '')}`)).toEqual([
      'GET /git/ref/heads/main', 'GET /git/commits/:sha', 'POST /git/trees', 'POST /git/commits', 'PATCH /git/refs/heads/main',
    ]);
    expect(gh.calls.at(-1)?.body).toMatchObject({ force: false });
  });
  it('blobs can be created first and referenced by sha in the tree', async () => {
    const b = await (await send('POST', '/git/blobs', { content: 'blobbed\n', encoding: 'utf-8' })).json() as { sha: string };
    expect(b.sha).toBe(gitBlobSha('blobbed\n'));
    const commit = await (await get(`/git/commits/${gh.head()}`)).json() as { tree: { sha: string } };
    const t = await send('POST', '/git/trees', { base_tree: commit.tree.sha, tree: [{ path: 'src/c.ts', mode: '100644', type: 'blob', sha: b.sha }] });
    expect(t.status).toBe(201);
  });
  it('rejects a bad tree, an unknown base_tree, a symlink-like mode, and a commit with an unknown parent', async () => {
    const commit = await (await get(`/git/commits/${gh.head()}`)).json() as { tree: { sha: string } };
    expect((await send('POST', '/git/trees', { base_tree: 'f'.repeat(40), tree: [{ path: 'a', mode: '100644', type: 'blob', content: 'x' }] })).status).toBe(422);
    expect((await send('POST', '/git/trees', { base_tree: commit.tree.sha, tree: [{ path: 'a', mode: '120000', type: 'blob', content: 'x' }] })).status).toBe(422);
    expect((await send('POST', '/git/trees', { base_tree: commit.tree.sha, tree: [] })).status).toBe(422);
    expect((await send('POST', '/git/commits', { message: 'm', tree: commit.tree.sha, parents: ['e'.repeat(40)] })).status).toBe(422);
    expect((await send('POST', '/git/commits', { message: '', tree: commit.tree.sha, parents: [gh.head()] })).status).toBe(422);
  });
  it('malformed JSON is 400', async () => {
    const r = await fetch(base() + '/git/trees', { method: 'POST', headers: H, body: '{nope' });
    expect(r.status).toBe(400);
  });
  it('PATCH with force:false is 422 when main moved (not a fast-forward) and leaves the head alone', async () => {
    const stale = gh.head();
    const commit = await (await get(`/git/commits/${stale}`)).json() as { tree: { sha: string } };
    const tree = await (await send('POST', '/git/trees', { base_tree: commit.tree.sha, tree: [{ path: 'src/n.ts', mode: '100644', type: 'blob', content: 'n' }] })).json() as { sha: string };
    const c = await (await send('POST', '/git/commits', { message: 'mine', tree: tree.sha, parents: [stale] })).json() as { sha: string };
    const other = gh.pushExternal({ 'other.txt': 'x' });
    const r = await send('PATCH', '/git/refs/heads/main', { sha: c.sha, force: false });
    expect(r.status).toBe(422);
    expect(((await r.json()) as { message: string }).message).toMatch(/fast forward/i);
    expect(gh.head()).toBe(other);
    expect(gh.refUpdates()).toBe(0);
  });
  it('PATCH to an unknown sha is 422; force:true may rewrite (the console never sends it)', async () => {
    expect((await send('PATCH', '/git/refs/heads/main', { sha: 'd'.repeat(40), force: false })).status).toBe(422);
    const c0 = gh.head();
    gh.pushExternal();
    const r = await send('PATCH', '/git/refs/heads/main', { sha: c0, force: true });
    expect(r.status).toBe(200);
  });
  it('a retry from step 1 after the head moved succeeds (the one allowed retry)', async () => {
    const first = gh.head();
    gh.pushExternal();
    const out = await commitOnce([{ path: 'src/r.ts', content: 'r' }]); // reads the new head
    expect(out.patch.status).toBe(200);
    expect(gh.commitsCreated()).toBe(1);
    expect(gh.head()).not.toBe(first);
  });
  it('setHead to an unknown sha moves main to unrelated history', async () => {
    gh.setHead('c'.repeat(40));
    expect(gh.head()).toBe('c'.repeat(40));
    const r = await (await get('/git/ref/heads/main')).json() as { object: { sha: string } };
    expect(r.object.sha).toBe('c'.repeat(40));
  });
});

describe('github mock: injected faults', () => {
  it('fails the next matching call once, then recovers', async () => {
    gh.inject({ method: 'PATCH', match: '/git/refs/', status: 409, body: { message: 'Conflict' } });
    const a = await commitOnce([{ path: 'src/z.ts', content: 'z' }]);
    expect(a.patch.status).toBe(409);
    expect(gh.refUpdates()).toBe(0);
    const b = await commitOnce([{ path: 'src/z.ts', content: 'z' }]);
    expect(b.patch.status).toBe(200);
  });
  it('401 on every call while times is large, with a body the console can map to "renew the token"', async () => {
    gh.inject({ match: /./, status: 401, body: { message: 'Bad credentials' }, times: 99 });
    const r = await get('/git/ref/heads/main');
    expect(r.status).toBe(401);
    expect(((await r.json()) as { message: string }).message).toBe('Bad credentials');
  });
  it('429 can carry retry-after', async () => {
    gh.inject({ match: '/git/ref/', status: 429, headers: { 'retry-after': '30' } });
    const r = await get('/git/ref/heads/main');
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('30');
  });
});

describe('github mock: lifecycle', () => {
  it('reset clears calls and restores the seed head', async () => {
    await commitOnce([{ path: 'src/q.ts', content: 'q' }]);
    gh.reset();
    expect(gh.calls).toEqual([]);
    expect(gh.commitsCreated()).toBe(0);
    expect(gh.filesAtHead()).toEqual({ 'src/a.ts': 'one\n', 'docs/x.md': 'doc\n' });
  });
  it('start(port) listens on the requested port and binds to loopback only', async () => {
    const other = await start(0);
    expect(other.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const again = await start(other.port).then(() => 'started', (e: NodeJS.ErrnoException) => e.code);
    expect(again).toBe('EADDRINUSE');
    await other.close();
  });
});
