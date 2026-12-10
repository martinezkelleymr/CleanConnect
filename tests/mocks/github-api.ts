// Local mock of the GitHub Git Data API, for tests only (no real GitHub call in CI, docs/05 section 1).
//
// The Agent Console reads its API base from process.env.GITHUB_API_URL, so a test points it at this server:
//   const gh = await start(0);            // 0 = a free port
//   process.env.GITHUB_API_URL = gh.url;  // or set it in the netlify dev environment
// and later asserts exactly one atomic commit and nothing else:
//   expect(gh.commitsCreated()).toBe(1); expect(gh.calls.filter(c => c.method === 'PATCH')).toHaveLength(1);
// "Zero calls to github.com" holds because the console has no other base URL in test; this mock only ever sees
// its own traffic, so the test also checks that the function's environment had GITHUB_API_URL set.
//
// Endpoints (the sequence in docs/04 section 6 and the github-commits-api skill):
//   GET   /repos/:o/:r/git/ref/heads/:branch       -> { ref, object: { sha, type: "commit" } }
//   GET   /repos/:o/:r/git/commits/:sha            -> { sha, tree: { sha }, parents: [{ sha }], message }
//   GET   /repos/:o/:r/git/trees/:sha?recursive=1  -> { sha, tree: [{ path, mode, type, sha }], truncated: false }
//   GET   /repos/:o/:r/contents/:path?ref=         -> { path, sha, type: "file" }     (blob sha for the stale-base check)
//   POST  /repos/:o/:r/git/blobs                   -> 201 { sha }
//   POST  /repos/:o/:r/git/trees                   -> 201 { sha }   (base_tree and entries validated, sha: null deletes)
//   POST  /repos/:o/:r/git/commits                 -> 201 { sha }
//   PATCH /repos/:o/:r/git/refs/heads/:branch      -> 200, or 422 when force is not true and the update is not a fast-forward
// Anything else is 404 { message: "Not Found" }. Auth is checked first: a missing or wrong Bearer token is 401.
//
// Faults: `inject({ method, match, status, body? , times? })` makes the next matching call(s) answer with that status
// (401 token expired, 403 secondary rate limit, 409/422 conflict, 429, 500). `pushExternal()` moves main as if
// someone else pushed, so a commit prepared on the old head is refused as a non-fast-forward.
//
// Recording: each call is kept as { n, method, path, query, status, body, hasAuth, apiVersion }. The Authorization value is
// never stored, only whether it was a well-formed Bearer header.

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';

export const MOCK_TOKEN = 'mock-github-token-for-tests'; // not a real token shape: the scan must stay clean

export interface GithubCall {
  n: number;
  method: string;
  path: string;
  query: string;
  status: number;
  body: unknown;
  hasAuth: boolean;
  apiVersion: string | null;
  accept: string | null;
}

export interface Fault {
  method?: string;
  /** A substring of the path or a RegExp. */
  match: string | RegExp;
  status: number;
  body?: Record<string, unknown>;
  /** How many calls to fail (default 1). */
  times?: number;
  headers?: Record<string, string>;
}

export interface StartOptions {
  owner?: string;
  repo?: string;
  branch?: string;
  /** Files at the initial head: path -> text content. */
  files?: Record<string, string>;
  /** The token the mock accepts (default MOCK_TOKEN). Use `null` to accept any non-empty Bearer. */
  token?: string | null;
}

export interface GithubMock {
  url: string;
  port: number;
  owner: string;
  repo: string;
  branch: string;
  /** Live array of every call, in order. */
  calls: GithubCall[];
  /** The current sha of the branch. */
  head(): string;
  /** Git blob sha (as `git hash-object` computes it) of a path at the current head, or null. */
  blobShaAt(path: string): string | null;
  /** The text of a file at the current head. */
  fileAt(path: string): string | null;
  /** All files at the current head. */
  filesAtHead(): Record<string, string>;
  /** Move the branch to an existing commit sha, or to a new unrelated synthetic commit when the sha is unknown. */
  setHead(sha: string): void;
  /** Simulate somebody else pushing to the branch (a child of the current head). Returns the new head sha. */
  pushExternal(files?: Record<string, string | null>, message?: string): string;
  /** Make the next matching call(s) fail. */
  inject(fault: Fault): void;
  /** Number of commits created through POST /git/commits (not counting seed or external commits). */
  commitsCreated(): number;
  /** Number of successful ref updates through PATCH. */
  refUpdates(): number;
  /** Commit objects created through the API, newest last. */
  createdCommits(): Array<{ sha: string; message: string; tree: string; parents: string[] }>;
  reset(): void;
  close(): Promise<void>;
}

interface TreeObj { files: Record<string, string> }
interface CommitObj { sha: string; tree: string; parents: string[]; message: string }

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
export const gitBlobSha = (content: string) => {
  const b = Buffer.from(content, 'utf8');
  return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
};

export async function start(port = 0, opts: StartOptions = {}): Promise<GithubMock> {
  const owner = opts.owner ?? 'cleanconnect-test';
  const repo = opts.repo ?? 'CleanConnect';
  const branch = opts.branch ?? 'main';
  const token = opts.token === undefined ? MOCK_TOKEN : opts.token;
  const seedFiles = opts.files ?? { 'README.md': 'seed\n', 'src/main.ts': 'export {};\n' };

  let calls: GithubCall[] = [];
  let faults: Array<Fault & { left: number }> = [];
  let blobs = new Map<string, string>(); // sha -> utf8 content (or base64 marker not needed: tests send utf-8)
  let trees = new Map<string, TreeObj>();
  let commits = new Map<string, CommitObj>();
  let created: string[] = [];
  let refUpdates = 0;
  let headSha = '';
  let counter = 0;

  const seedCommit = (files: Record<string, string>, parents: string[], message: string): string => {
    const treeSha = sha1('tree' + JSON.stringify(Object.entries(files).sort()));
    trees.set(treeSha, { files: { ...files } });
    const sha = sha1(`commit${++counter}${treeSha}${parents.join()}${message}`);
    commits.set(sha, { sha, tree: treeSha, parents, message });
    return sha;
  };
  const init = () => {
    calls = []; faults = []; blobs = new Map(); trees = new Map(); commits = new Map(); created = []; refUpdates = 0; counter = 0;
    headSha = seedCommit(seedFiles, [], 'seed');
  };
  init();

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'x-github-request-id': 'MOCK', ...headers });
    res.end(text);
  };

  const readBody = (req: IncomingMessage): Promise<string> => new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

  const isAncestor = (ancestor: string, of: string): boolean => {
    const seen = new Set<string>();
    const stack = [of];
    while (stack.length) {
      const s = stack.pop() as string;
      if (s === ancestor) return true;
      if (seen.has(s)) continue;
      seen.add(s);
      const c = commits.get(s);
      if (c) stack.push(...c.parents);
    }
    return false;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? 'GET';
    const u = new URL(req.url ?? '/', 'http://mock');
    const path = decodeURIComponent(u.pathname);
    const raw = method === 'GET' || method === 'HEAD' ? '' : await readBody(req);
    let body: unknown = undefined;
    let badJson = false;
    if (raw) { try { body = JSON.parse(raw); } catch { badJson = true; } }

    const authz = String(req.headers['authorization'] ?? '');
    const bearer = /^Bearer\s+(\S+)$/.exec(authz);
    const hasAuth = !!bearer;
    const rec: GithubCall = {
      n: calls.length + 1, method, path, query: u.search, status: 0, body,
      hasAuth, apiVersion: (req.headers['x-github-api-version'] as string) ?? null, accept: (req.headers['accept'] as string) ?? null,
    };
    const reply = (status: number, payload: unknown, headers?: Record<string, string>) => {
      rec.status = status;
      calls.push(rec);
      json(res, status, payload, headers);
    };

    // Injected faults come first, after recording, so a test can assert on the attempt.
    const fi = faults.findIndex((f) => (!f.method || f.method === method) && f.left > 0 && (typeof f.match === 'string' ? path.includes(f.match) : f.match.test(path)));
    if (fi >= 0) {
      const f = faults[fi];
      f.left -= 1;
      return reply(f.status, f.body ?? { message: `Injected ${f.status}` }, f.headers);
    }
    if (!bearer || (token !== null && bearer[1] !== token)) return reply(401, { message: 'Bad credentials' });
    if (badJson) return reply(400, { message: 'Problems parsing JSON' });

    const base = `/repos/${owner}/${repo}`;
    if (!path.startsWith(base + '/')) return reply(404, { message: 'Not Found' });
    const rest = path.slice(base.length); // starts with "/"

    // GET ref
    let m = /^\/git\/ref\/heads\/(.+)$/.exec(rest);
    if (m && method === 'GET') {
      if (m[1] !== branch) return reply(404, { message: 'Not Found' });
      return reply(200, { ref: `refs/heads/${branch}`, object: { sha: headSha, type: 'commit' } });
    }
    // GET commit
    m = /^\/git\/commits\/([0-9a-f]{40})$/.exec(rest);
    if (m && method === 'GET') {
      const c = commits.get(m[1]);
      if (!c) return reply(404, { message: 'Not Found' });
      return reply(200, { sha: c.sha, tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })), message: c.message });
    }
    // GET tree
    m = /^\/git\/trees\/([0-9a-f]{40})$/.exec(rest);
    if (m && method === 'GET') {
      const t = trees.get(m[1]);
      if (!t) return reply(404, { message: 'Not Found' });
      const tree = Object.entries(t.files).sort(([a], [b]) => a.localeCompare(b)).map(([p, c]) => ({ path: p, mode: '100644', type: 'blob', sha: gitBlobSha(c) }));
      return reply(200, { sha: m[1], tree, truncated: false });
    }
    // GET contents (blob sha of one path at ?ref= or at head)
    m = /^\/contents\/(.+)$/.exec(rest);
    if (m && method === 'GET') {
      const ref = u.searchParams.get('ref');
      const sha = ref && commits.has(ref) ? ref : headSha;
      const content = trees.get((commits.get(sha) as CommitObj).tree)?.files[m[1]];
      if (content === undefined) return reply(404, { message: 'Not Found' });
      return reply(200, { type: 'file', path: m[1], sha: gitBlobSha(content), size: Buffer.byteLength(content), encoding: 'base64', content: Buffer.from(content).toString('base64') });
    }
    // POST blob
    if (rest === '/git/blobs' && method === 'POST') {
      const b = body as { content?: unknown; encoding?: unknown } | undefined;
      if (!b || typeof b.content !== 'string') return reply(422, { message: 'Validation Failed', errors: [{ resource: 'Blob', field: 'content', code: 'missing' }] });
      const text = b.encoding === 'base64' ? Buffer.from(b.content, 'base64').toString('utf8') : b.content;
      const sha = gitBlobSha(text);
      blobs.set(sha, text);
      return reply(201, { sha, url: `${base}/git/blobs/${sha}` });
    }
    // POST tree
    if (rest === '/git/trees' && method === 'POST') {
      const b = body as { base_tree?: unknown; tree?: unknown } | undefined;
      if (!b || !Array.isArray(b.tree) || b.tree.length === 0) return reply(422, { message: 'Validation Failed', errors: [{ resource: 'Tree', field: 'tree', code: 'missing' }] });
      let files: Record<string, string> = {};
      if (b.base_tree !== undefined) {
        const bt = typeof b.base_tree === 'string' ? trees.get(b.base_tree) : undefined;
        if (!bt) return reply(422, { message: 'Validation Failed', errors: [{ resource: 'Tree', field: 'base_tree', code: 'invalid' }] });
        files = { ...bt.files };
      }
      for (const e of b.tree as Array<Record<string, unknown>>) {
        const okMode = e.mode === '100644' || e.mode === '100755' || e.mode === '040000';
        if (typeof e.path !== 'string' || !e.path || !okMode || e.type !== 'blob') {
          return reply(422, { message: 'Validation Failed', errors: [{ resource: 'Tree', field: 'tree', code: 'invalid' }] });
        }
        if (e.sha === null) { delete files[e.path]; continue; }
        if (typeof e.content === 'string') files[e.path] = e.content;
        else if (typeof e.sha === 'string' && blobs.has(e.sha)) files[e.path] = blobs.get(e.sha) as string;
        else return reply(422, { message: 'Validation Failed', errors: [{ resource: 'Tree', field: 'tree.sha', code: 'invalid' }] });
      }
      const sha = sha1('tree' + JSON.stringify(Object.entries(files).sort()));
      trees.set(sha, { files });
      return reply(201, { sha, url: `${base}/git/trees/${sha}`, tree: [], truncated: false });
    }
    // POST commit
    if (rest === '/git/commits' && method === 'POST') {
      const b = body as { message?: unknown; tree?: unknown; parents?: unknown } | undefined;
      if (!b || typeof b.message !== 'string' || !b.message || typeof b.tree !== 'string' || !trees.has(b.tree) || !Array.isArray(b.parents) || !b.parents.every((p) => typeof p === 'string' && commits.has(p))) {
        return reply(422, { message: 'Validation Failed', errors: [{ resource: 'Commit', field: 'tree or parents', code: 'invalid' }] });
      }
      const sha = sha1(`commit${++counter}${b.tree}${(b.parents as string[]).join()}${b.message}`);
      commits.set(sha, { sha, tree: b.tree, parents: b.parents as string[], message: b.message });
      created.push(sha);
      return reply(201, { sha, tree: { sha: b.tree }, parents: (b.parents as string[]).map((p) => ({ sha: p })), message: b.message });
    }
    // PATCH ref
    m = /^\/git\/refs\/heads\/(.+)$/.exec(rest);
    if (m && method === 'PATCH') {
      if (m[1] !== branch) return reply(422, { message: 'Reference does not exist' });
      const b = body as { sha?: unknown; force?: unknown } | undefined;
      if (!b || typeof b.sha !== 'string') return reply(422, { message: 'Validation Failed', errors: [{ resource: 'Reference', field: 'sha', code: 'missing' }] });
      if (!commits.has(b.sha)) return reply(422, { message: 'Object does not exist' });
      if (b.force !== true && !isAncestor(headSha, b.sha)) return reply(422, { message: 'Update is not a fast forward' });
      headSha = b.sha;
      refUpdates += 1;
      return reply(200, { ref: `refs/heads/${branch}`, object: { sha: headSha, type: 'commit' } });
    }
    return reply(404, { message: 'Not Found' });
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((e) => { json(res, 500, { message: 'mock error', detail: String(e) }); });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve()); });
  const actual = (server.address() as AddressInfo).port;

  const filesAtHead = () => ({ ...(trees.get((commits.get(headSha) as CommitObj).tree) as TreeObj).files });

  return {
    url: `http://127.0.0.1:${actual}`,
    port: actual, owner, repo, branch,
    get calls() { return calls; },
    head: () => headSha,
    blobShaAt: (p) => { const c = filesAtHead()[p]; return c === undefined ? null : gitBlobSha(c); },
    fileAt: (p) => filesAtHead()[p] ?? null,
    filesAtHead,
    setHead(sha) {
      if (!commits.has(sha)) {
        const files = filesAtHead();
        const treeSha = sha1('tree' + JSON.stringify(Object.entries(files).sort()));
        commits.set(sha, { sha, tree: treeSha, parents: [], message: 'synthetic head' });
      }
      headSha = sha;
    },
    pushExternal(changes = { 'external.txt': 'pushed by someone else\n' }, message = 'external push') {
      const files = filesAtHead();
      for (const [p, c] of Object.entries(changes)) { if (c === null) delete files[p]; else files[p] = c; }
      headSha = seedCommit(files, [headSha], message);
      return headSha;
    },
    inject(f) { faults.push({ ...f, left: f.times ?? 1 }); },
    commitsCreated: () => created.length,
    refUpdates: () => refUpdates,
    createdCommits: () => created.map((s) => { const c = commits.get(s) as CommitObj; return { sha: c.sha, message: c.message, tree: c.tree, parents: c.parents }; }),
    reset: init,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  } as GithubMock;
}

export { start as startGithubMock };
