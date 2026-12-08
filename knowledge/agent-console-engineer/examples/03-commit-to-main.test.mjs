import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commitToMain } from './03-commit-to-main.mjs';

function fakeGitHub({ refConflict = false } = {}) {
  const calls = [];
  const routes = {
    'GET /repos/o/r/git/ref/heads/main': { object: { sha: 'parent1' } },
    'GET /repos/o/r/git/commits/parent1': { tree: { sha: 'tree0' } },
    'POST /repos/o/r/git/trees': { sha: 'tree1' },
    'POST /repos/o/r/git/commits': { sha: 'commit1' },
    'PATCH /repos/o/r/git/refs/heads/main': refConflict ? null : { ref: 'refs/heads/main' },
  };
  const fetchImpl = async (url, init) => {
    const key = `${init.method} ${new URL(url).pathname}`;
    calls.push({ key, headers: init.headers, body: init.body && JSON.parse(init.body) });
    const data = routes[key];
    return data ? new Response(JSON.stringify(data), { status: 200 }) : new Response('{"message":"Update is not a fast forward"}', { status: 422 });
  };
  return { calls, fetchImpl };
}
const files = [{ path: 'src/a.js', content: 'export const a = 1;\n' }, { path: 'docs/old.md', action: 'delete' }];

test('makes one atomic commit in the documented order', async () => {
  const gh = fakeGitHub();
  const sha = await commitToMain({ owner: 'o', repo: 'r', token: 't', message: 'Agent: add a', files, fetchImpl: gh.fetchImpl });
  assert.equal(sha, 'commit1');
  assert.deepEqual(gh.calls.map((c) => c.key.split(' ')[0] + ' ' + c.key.split('/').slice(4).join('/')),
    ['GET git/ref/heads/main', 'GET git/commits/parent1', 'POST git/trees', 'POST git/commits', 'PATCH git/refs/heads/main']);
  const tree = gh.calls[2].body;
  assert.equal(tree.base_tree, 'tree0');
  assert.deepEqual(tree.tree[1], { path: 'docs/old.md', mode: '100644', type: 'blob', sha: null });
  assert.deepEqual(gh.calls[3].body.parents, ['parent1']);
  assert.equal(gh.calls[4].body.force, false);
  assert.equal(gh.calls[0].headers['X-GitHub-Api-Version'], '2026-03-10');
});
test('reports a moved main instead of force-pushing', async () => {
  const gh = fakeGitHub({ refConflict: true });
  await assert.rejects(commitToMain({ owner: 'o', repo: 'r', token: 't', message: 'm', files, fetchImpl: gh.fetchImpl }), /main moved/);
});
test('refuses protected paths before any GitHub call', async () => {
  const gh = fakeGitHub();
  await assert.rejects(commitToMain({ owner: 'o', repo: 'r', token: 't', message: 'm',
    files: [{ path: '.claude/agents/orchestrator.md', content: 'x' }], fetchImpl: gh.fetchImpl }), /protected/);
  assert.equal(gh.calls.length, 0);
});
