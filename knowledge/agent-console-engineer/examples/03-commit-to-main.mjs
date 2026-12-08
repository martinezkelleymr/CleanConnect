// Example 3: Approve → one atomic commit on main with the Git Data API.
// Sources: https://docs.github.com/en/rest/git/refs , /git/commits , /git/trees
import { toTreeEntries } from './02-path-policy.mjs';   // one source for the path rules AND the mode-100644 rule

export async function commitToMain({ owner, repo, token, message, files, fetchImpl = fetch }) {
  const entries = toTreeEntries(files);   // validates the whole proposal (throws 'Rejected: ...') before any network call
  const api = async (method, path, body) => {
    const res = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
                 'X-GitHub-Api-Version': '2026-03-10', 'User-Agent': 'cleanconnect-agent-console',
                 ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) { const e = new Error(`GitHub ${method} ${path} → ${res.status}`); e.status = res.status; throw e; }
    return res.json();
  };
  const parent = (await api('GET', '/git/ref/heads/main')).object.sha;
  const baseTree = (await api('GET', `/git/commits/${parent}`)).tree.sha;
  const tree = await api('POST', '/git/trees', {
    base_tree: baseTree,
    tree: entries,
  });
  const commit = await api('POST', '/git/commits', { message, tree: tree.sha, parents: [parent] });
  try {
    await api('PATCH', '/git/refs/heads/main', { sha: commit.sha, force: false });
  } catch (e) {
    if (e.status === 422) throw new Error('main moved since the proposal was made; refresh and approve again');
    throw e;
  }
  return commit.sha;
}
