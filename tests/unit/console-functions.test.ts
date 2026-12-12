// @vitest-environment node
// Function tests for console.ts, agent-chat.ts and agent-job-background.ts (Wave 2): injected deps, memory Blobs,
// a fake guard per persona, Tessa's GitHub and Anthropic loopback mocks. No real Supabase, Claude or GitHub call.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { start as startGithub, type GithubMock } from '../mocks/github-api';
import { start as startAnthropic, budget400, proposeChange, text, type AnthropicMock } from '../mocks/anthropic-sse';
import { ADMIN_ID, AGENTS_BUNDLE, ConsoleClient, createHarness, SESSION_ID, SITE, type Harness } from '../support/console-harness';
import { CONSOLE_PASSWORD_STEP } from '../../netlify/functions/_lib/console/cookie';
import { createAgentRegistry } from '../../netlify/functions/_lib/console/agents';
import { UNKNOWN_IP_SUBJECT, defaultDeps as consoleDefaultDeps } from '../../netlify/functions/console';
import { defaultDeps as chatDefaultDeps } from '../../netlify/functions/agent-chat';
import { prepareProposal, saveProposal } from '../../netlify/functions/_lib/console/proposals';
import { GitHubClient, readGitHubConfig } from '../../netlify/functions/_lib/console/github';
import { signTrigger } from '../../netlify/functions/_lib/console/jobs';
import { envWithDeployContext } from '../../netlify/functions/_lib/console/runtime';
import { testOverridesAllowed } from '../../netlify/functions/_lib/console/common';

const SEED = { 'src/pages/home.ts': 'export const home = 1;\n', 'docs/notes.md': '# Notes\n' };
let gh: GithubMock;
let ai: AnthropicMock;
beforeAll(async () => { gh = await startGithub(0, { files: SEED }); ai = await startAnthropic(0); });
afterAll(async () => { await gh.close(); await ai.close(); });
beforeEach(() => { gh.reset(); ai.reset(); });

// The GitHub write path needs the D15-2 tripwire open (passwordStep: true, a test seam); tripwireHarness() is production.
const full = () => createHarness({ githubUrl: gh.url, githubRepo: `${gh.owner}/${gh.repo}`, anthropicUrl: ai.url, passwordStep: true });
const tripwireHarness = () => createHarness({ githubUrl: gh.url, githubRepo: `${gh.owner}/${gh.repo}`, anthropicUrl: ai.url });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const auditEvents = async (h: Harness): Promise<string[]> => {
  const audit = h.deps.store('audit');
  const { blobs } = await audit.list();
  return Promise.all(blobs.map(async (b) => ((await audit.get(b.key, { type: 'json' })) as { event: string }).event));
};

async function seedProposal(h: Harness, files = [{ path: 'src/pages/home.ts', action: 'update' as const, content: 'export const home = 2;\n' }]) {
  const cfg = readGitHubConfig(h.deps.env);
  if (!cfg.ok) throw new Error('github config');
  const prepared = await prepareProposal({ summary: 'Change home', files, agent: 'pwa-mobile-expert', modelId: 'claude-sonnet-5-5',
    source: { kind: 'job', id: '00000000-0000-4000-8000-00000000b001' }, userId: '00000000-0000-4000-8000-0000000000f1' }, new GitHubClient(cfg.config));
  if (!prepared.ok) throw new Error(prepared.errors.join());
  return saveProposal(h.stores.get('proposals') ?? h.deps.store('proposals'), prepared, null);
}

describe('gate order (kill switch, guard, cookie, CSRF)', () => {
  it('503 disabled when CONSOLE_ENABLED is not "true", before the guard', async () => {
    const h = await createHarness({ env: { CONSOLE_ENABLED: 'false' } });
    h.who = 'anon';
    const r = await new ConsoleClient(h).send('GET', '/api/console/session');
    expect(r.status).toBe(503);
    expect((await json(r)).error).toBe('disabled');
  });
  it('401 without a token, 403 forbidden for a non-admin', async () => {
    const h = await createHarness();
    const c = new ConsoleClient(h);
    for (const [who, status, code] of [['anon', 401, 'no_token'], ['customer', 403, 'forbidden']] as const) {
      h.who = who;
      const r = await c.send('GET', '/api/console/agents');
      expect([r.status, (await json(r)).error]).toEqual([status, code]);
    }
  });
  it('401 console_session_required without the console cookie; login sets it and returns the CSRF token only there', async () => {
    const h = await createHarness();
    const c = new ConsoleClient(h);
    const before = await c.send('GET', '/api/console/session');
    expect([before.status, (await json(before)).error]).toEqual([401, 'console_session_required']);
    const login = await c.login();
    expect(login.status).toBe(200);
    expect(login.headers.get('set-cookie')).toMatch(/^__Host-cc_console=.+; Path=\/; Secure; HttpOnly; SameSite=Strict/);
    const s = await c.send('GET', '/api/console/session');
    expect(s.status).toBe(200);
    expect(await json(s)).not.toHaveProperty('csrf');
  });
  it('CL-5 / W2-2(c): a GET without X-Console-CSRF is 403 csrf_failed even with a valid cookie', async () => {
    const h = await createHarness();
    const c = new ConsoleClient(h);
    await c.login();
    const token = c.csrf;
    c.csrf = null;
    const r = await c.send('GET', '/api/console/agents');
    expect([r.status, (await json(r)).error]).toEqual([403, 'csrf_failed']);
    c.csrf = token;
    expect((await c.send('GET', '/api/console/agents')).status).toBe(200);
  });
  it('login takes no password: a signed-in super_admin gets the cookie, the CSRF token and the agents', async () => {
    const h = await createHarness();
    expect(h.deps.env.CONSOLE_PASSWORD_HASH).toBeUndefined(); // unset: the console still works
    const c = new ConsoleClient(h);
    const login = await c.login();
    expect(login.status).toBe(200);
    expect(login.headers.get('set-cookie')).toMatch(/^__Host-cc_console=.+; Path=\/; Secure; HttpOnly; SameSite=Strict/);
    expect(c.csrf).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    const agents = await c.send('GET', '/api/console/agents');
    expect(agents.status).toBe(200);
    expect(((await json(agents)).agents as unknown[]).length).toBe(2);
    expect(await auditEvents(h)).toContain('login_ok');
  });
  it('CONSOLE_PASSWORD_HASH is ignored when set, and a password in the body is neither needed nor checked', async () => {
    const h = await createHarness({ env: { CONSOLE_PASSWORD_HASH: `scrypt$131072$8$1$${Buffer.alloc(16, 1).toString('base64')}$${Buffer.alloc(32, 2).toString('base64')}` } });
    for (const body of [{}, { password: 'anything at all' }, { password: 42 }, undefined]) {
      const c = new ConsoleClient(h);
      const r = await c.login(body);
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect((await c.send('GET', '/api/console/agents')).status).toBe(200);
    }
  });
  it('a non-super_admin is still 403 forbidden at login and gets no cookie or token; no token is 401', async () => {
    const h = await createHarness();
    const c = new ConsoleClient(h);
    for (const [who, status, code] of [['customer', 403, 'forbidden'], ['anon', 401, 'no_token']] as const) {
      h.who = who;
      const r = await c.login();
      expect([r.status, (await json(r)).error]).toEqual([status, code]);
      expect(r.headers.get('set-cookie')).toBeNull();
      expect(c.csrf).toBeNull();
    }
    expect(await auditEvents(h)).not.toContain('login_ok');
  });
  it('a cross-site login is refused: foreign, opaque or missing Origin, or Sec-Fetch-Site other than same-origin', async () => {
    const h = await createHarness();
    const c = new ConsoleClient(h);
    const cases: Array<Record<string, string>> = [
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { origin: SITE, 'sec-fetch-site': 'cross-site' },
      { origin: SITE, 'sec-fetch-site': 'same-site' },
    ];
    for (const extra of cases) {
      const r = await h.console(c.request('POST', '/api/console/login', {}, extra));
      expect([r.status, (await json(r)).error], JSON.stringify(extra)).toEqual([403, 'csrf_failed']);
      expect(r.headers.get('set-cookie')).toBeNull();
    }
    const noOrigin = c.request('POST', '/api/console/login', {});
    noOrigin.headers.delete('origin');
    const r = await h.console(noOrigin);
    expect([r.status, (await json(r)).error]).toEqual([403, 'csrf_failed']);
    expect((await h.console(c.request('GET', '/api/console/login'))).status).toBe(405);
    expect(await auditEvents(h)).not.toContain('login_ok');
  });
  it('login is rate limited: the 11th login in 15 minutes is 429 rate_limited with Retry-After, and it is audited', async () => {
    let now = Date.UTC(2026, 11, 12, 15, 0, 0);
    const h = await createHarness({ now: () => now });
    const c = new ConsoleClient(h);
    for (let i = 0; i < 10; i++) expect((await c.login()).status).toBe(200);
    const r = await c.login();
    expect([r.status, (await json(r)).error]).toEqual([429, 'rate_limited']);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(r.headers.get('set-cookie')).toBeNull();
    expect(await auditEvents(h)).toContain('login_rate_limited');
    now += 15 * 60_000 + 1000;
    expect((await c.login()).status).toBe(200);
  });
});

describe('read-only mode ($0 when keys are unset)', () => {
  it('lists agents, chat is chat_not_configured, Approve is github_not_configured, no upstream call', async () => {
    const h = await createHarness();
    const c = new ConsoleClient(h);
    await c.login();
    const s = await json(await c.send('GET', '/api/console/session'));
    expect(s).toMatchObject({ read_only: true, chat_configured: false, github_configured: false, approvals_left_today: 5, deploy_limit: 18, deploy_warn_at: 15 });
    const agents = await json(await c.send('GET', '/api/console/agents'));
    expect((agents.agents as unknown[]).length).toBe(2);
    const chat = await c.send('POST', '/api/agent-chat', { agent: 'pwa-mobile-expert', messages: [{ role: 'user', content: 'hi' }] });
    expect([chat.status, (await json(chat)).error]).toEqual([503, 'chat_not_configured']);
    const approve = await c.send('POST', '/api/console/approve/00000000-0000-4000-8000-000000000001', { content_hash: 'a'.repeat(64) });
    expect([approve.status, (await json(approve)).error]).toEqual([503, 'github_not_configured']);
    expect(ai.calls.length).toBe(0);
    expect(gh.calls.length).toBe(0);
  });
});

describe('D15-2 tripwire: CONSOLE_PASSWORD_STEP is false, so GitHub writes stay off even with GITHUB_TOKEN set', () => {
  it('the constant is false and production deps never override it', async () => {
    expect(CONSOLE_PASSWORD_STEP).toBe(false);
    const deps = consoleDefaultDeps(createAgentRegistry(AGENTS_BUNDLE), { deploy: { context: 'production' } });
    expect(deps).not.toHaveProperty('passwordStep');
    expect(chatDefaultDeps(createAgentRegistry(AGENTS_BUNDLE), { deploy: { context: 'production' } })).not.toHaveProperty('passwordStep');
  });
  it('Approve: token set → 503 github_not_configured, zero GitHub calls, no approval or deploy slot used, audited', async () => {
    const h = await tripwireHarness();
    expect(readGitHubConfig(h.deps.env).ok).toBe(true); // the token IS set
    const c = new ConsoleClient(h);
    await c.login();
    const saved = await seedProposal(h); // seeding talks to the mock directly, not through the console
    const view = await json(await c.send('GET', `/api/console/proposal/${saved.id}`));
    const before = gh.calls.length;
    const r = await c.send('POST', `/api/console/approve/${saved.id}`, { content_hash: view.content_hash });
    expect([r.status, (await json(r)).error]).toEqual([503, 'github_not_configured']);
    expect(gh.calls.length).toBe(before);
    expect(gh.commitsCreated()).toBe(0);
    const s = await json(await c.send('GET', '/api/console/session'));
    expect(s).toMatchObject({ approvals_left_today: 5, deploys_this_month: 0 });
    expect((await json(await c.send('GET', `/api/console/proposal/${saved.id}`))).status).toBe('pending');
    const audit = h.deps.store('audit');
    const entries = await Promise.all((await audit.list()).blobs.map(async (b) => (await audit.get(b.key, { type: 'json' })) as Record<string, unknown>));
    expect(entries.filter((e) => e.event === 'github_not_configured')).toEqual([expect.objectContaining({ code: 'console_gate_incomplete', proposal_id: saved.id })]);
  });
  it('Revert: token set → 503 github_not_configured with zero GitHub calls', async () => {
    const h = await tripwireHarness();
    const c = new ConsoleClient(h);
    await c.login();
    const before = gh.calls.length;
    const r = await c.send('POST', '/api/console/revert', {});
    expect([r.status, (await json(r)).error]).toEqual([503, 'github_not_configured']);
    expect(gh.calls.length).toBe(before);
    expect(await auditEvents(h)).toContain('github_not_configured');
  });
  it('the session reports it like a missing token (read-only), and a job start is refused before any Claude call', async () => {
    const h = await tripwireHarness();
    const c = new ConsoleClient(h);
    await c.login();
    const s = await json(await c.send('GET', '/api/console/session'));
    expect(s).toMatchObject({ chat_configured: true, github_configured: false, jobs_configured: false, read_only: true });
    const r = await c.send('POST', '/api/console/agent-job', { agent: 'pwa-mobile-expert', task: 'Change the home page' });
    expect([r.status, (await json(r)).error]).toEqual([503, 'github_not_configured']);
    expect(ai.calls.length).toBe(0);
    expect(gh.calls.length).toBe(0);
  });
});

describe('D15-3 and D15-5: login rate-limit audit and the no-IP subject', () => {
  const OTHER_ADMIN = '00000000-0000-4000-8000-0000000000f2';
  /** Two super_admins; the fake guard answers for whichever is "signed in". */
  const twoAdmins = async (now: () => number) => {
    const who = { id: ADMIN_ID };
    const h = await createHarness({ now, guard: async () => ({ ok: true, caller: { userId: who.id, sessionId: SESSION_ID, role: 'super_admin' } as never }) });
    return { h, who };
  };
  it('D15-3: login_rate_limited is audited once per subject and window, not on every refused call', async () => {
    let now = Date.UTC(2026, 11, 12, 15, 0, 0);
    const h = await createHarness({ now: () => now });
    const c = new ConsoleClient(h);
    for (let i = 0; i < 10; i++) expect((await c.login()).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await c.login()).status).toBe(429);
    expect((await auditEvents(h)).filter((e) => e === 'login_rate_limited')).toHaveLength(1);
    now += 15 * 60_000 + 1000; // a new window: 10 more, then one more audit entry
    for (let i = 0; i < 10; i++) expect((await c.login()).status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await c.login()).status).toBe(429);
    expect((await auditEvents(h)).filter((e) => e === 'login_rate_limited')).toHaveLength(2);
  });
  it('D15-5: requests with no client IP share the ip:unknown counter instead of skipping the per-IP limit', async () => {
    const now = Date.UTC(2026, 11, 12, 15, 0, 0);
    const { h, who } = await twoAdmins(() => now);
    const c = new ConsoleClient(h); // the harness sends no x-nf-client-connection-ip and no context.ip
    for (let i = 0; i < 10; i++) expect((await c.login()).status).toBe(200);
    expect((await h.deps.counters().read(`login-ip:${UNKNOWN_IP_SUBJECT}`))?.record.count).toBe(10);
    who.id = OTHER_ADMIN; // a different user, its own per-user counter is empty, but the shared no-IP counter is full
    const r = await c.login();
    expect([r.status, (await json(r)).error]).toEqual([429, 'rate_limited']);
    const withIp = await h.console(c.request('POST', '/api/console/login', {}, { 'x-nf-client-connection-ip': '203.0.113.7' }));
    expect(withIp.status).toBe(200); // a request with an IP is counted under its own hashed IP
  });
});

describe('Approve', () => {
  it('commits once to main; a repeated Approve is 409 already_committed with the same commit; counters move', async () => {
    const h = await full();
    const c = new ConsoleClient(h);
    await c.login();
    const saved = await seedProposal(h);
    const view = await json(await c.send('GET', `/api/console/proposal/${saved.id}`));
    expect(view.status).toBe('pending');
    const r = await c.send('POST', `/api/console/approve/${saved.id}`, { content_hash: view.content_hash });
    expect(r.status).toBe(200);
    const out = await json(r);
    expect(out).toMatchObject({ already_committed: false, approvals_left_today: 4, deploys_this_month: 1 });
    expect(String(out.commit_url)).toMatch(/^https:\/\/github\.com\//);
    expect(gh.commitsCreated()).toBe(1);
    const again = await c.send('POST', `/api/console/approve/${saved.id}`, { content_hash: view.content_hash });
    const body = await json(again);
    expect([again.status, body.error, body.commit_sha]).toEqual([409, 'already_committed', out.commit_sha]);
    expect(gh.commitsCreated()).toBe(1);
  });
  it('a wrong content hash is 409 proposal_changed and uses no approval', async () => {
    const h = await full();
    const c = new ConsoleClient(h);
    await c.login();
    const saved = await seedProposal(h);
    const r = await c.send('POST', `/api/console/approve/${saved.id}`, { content_hash: 'b'.repeat(64) });
    expect([r.status, (await json(r)).error]).toEqual([409, 'proposal_changed']);
    expect((await json(await c.send('GET', '/api/console/session'))).approvals_left_today).toBe(5);
  });
  it('a stale base is 409 stale_proposal and nothing is committed', async () => {
    const h = await full();
    const c = new ConsoleClient(h);
    await c.login();
    const saved = await seedProposal(h);
    gh.pushExternal({ 'src/pages/home.ts': 'export const home = 9;\n' });
    const r = await c.send('POST', `/api/console/approve/${saved.id}`, { content_hash: saved.content_hash });
    expect([r.status, (await json(r)).error]).toEqual([409, 'stale_proposal']);
  });
  it('blocks at 18 deploys a month (429 deploy_budget_blocked) but a docs-only change still commits', async () => {
    const h = await full();
    const c = new ConsoleClient(h);
    await c.login();
    const month = new Date().toISOString().slice(0, 7);
    await h.deps.store('budgets').setJSON(`deploys/${month}`, { count: 18 });
    const code = await seedProposal(h);
    const r = await c.send('POST', `/api/console/approve/${code.id}`, { content_hash: code.content_hash });
    expect([r.status, (await json(r)).error]).toEqual([429, 'deploy_budget_blocked']);
    expect(r.headers.get('retry-after')).toMatch(/^\d+$/);
    const docs = await seedProposal(h, [{ path: 'docs/notes.md', action: 'update', content: '# Notes 2\n' }]);
    expect((await c.send('POST', `/api/console/approve/${docs.id}`, { content_hash: docs.content_hash })).status).toBe(200);
  });
  it('reject is final: a rejected proposal cannot be approved', async () => {
    const h = await full();
    const c = new ConsoleClient(h);
    await c.login();
    const saved = await seedProposal(h);
    expect((await c.send('POST', `/api/console/reject/${saved.id}`, {})).status).toBe(200);
    const r = await c.send('POST', `/api/console/approve/${saved.id}`, { content_hash: saved.content_hash });
    expect([r.status, (await json(r)).error]).toEqual([409, 'invalid_transition']);
    expect(gh.commitsCreated()).toBe(0);
  });
});

describe('chat and jobs', () => {
  it('streams SSE text and a done event; the budget 400 sets the monthly flag and later turns are 429 before Claude', async () => {
    const h = await full();
    const c = new ConsoleClient(h);
    await c.login();
    ai.enqueue(text('Hello there'));
    const r = await c.send('POST', '/api/agent-chat', { agent: 'pwa-mobile-expert', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.headers.get('content-type')).toMatch(/text\/event-stream/);
    const body = await r.text();
    expect(body).toContain('"text"');
    expect(body).toContain('"done":true');
    ai.enqueue(budget400());
    const b = await (await c.send('POST', '/api/agent-chat', { agent: 'pwa-mobile-expert', messages: [{ role: 'user', content: 'hi' }] })).text();
    expect(b).toContain('"error":"budget_reached"');
    const calls = ai.calls.length;
    const third = await c.send('POST', '/api/agent-chat', { agent: 'pwa-mobile-expert', messages: [{ role: 'user', content: 'hi' }] });
    expect([third.status, (await json(third)).error]).toEqual([429, 'budget_reached']);
    expect(ai.calls.length).toBe(calls);
  });
  it('a job runs in the background and ends with a proposal the lead can open', async () => {
    const h = await full();
    const c = new ConsoleClient(h);
    await c.login();
    ai.enqueue(proposeChange({ summary: 'Docs tweak', files: [{ path: 'docs/notes.md', action: 'update', content: '# Notes (edited)\n' }] }));
    ai.enqueue(text('Done.'));
    const r = await c.send('POST', '/api/console/agent-job', { agent: 'pwa-mobile-expert', task: 'Edit the notes' });
    expect(r.status).toBe(202);
    const { job_id } = await json(r) as { job_id: string };
    await Promise.all(h.jobRuns);
    const job = await json(await c.send('GET', `/api/console/job/${job_id}`));
    expect(job.status).toBe('proposal_ready');
    const p = await json(await c.send('GET', `/api/console/proposal/${job.proposal_id}`));
    expect(p.files).toHaveLength(1);
  });
  it('the background function refuses an unsigned or replayed trigger', async () => {
    const h = await full();
    const id = '00000000-0000-4000-8000-00000000c001';
    const post = (headers: Record<string, string>) => h.background(new Request(`${SITE}/.netlify/functions/agent-job-background`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ jobId: id }) }));
    expect((await post({})).status).toBe(401);
    const old = Math.floor(Date.now() / 1000) - 120;
    expect((await post({ 'x-job-ts': String(old), 'x-job-sig': signTrigger('j'.repeat(48), id, old) })).status).toBe(401);
  });
});

describe('CL-9: test overrides follow context.deploy.context, not a CONTEXT env var', () => {
  it('drops an env CONTEXT and uses the deploy context', () => {
    expect(envWithDeployContext({ CONTEXT: 'dev', A: '1' }, undefined)).toEqual({ A: '1' });
    expect(envWithDeployContext({ CONTEXT: 'dev' }, { deploy: { context: 'production' } })).toEqual({ CONTEXT: 'production' });
    expect(testOverridesAllowed(envWithDeployContext({ CC_TEST_MODE: '1', CONTEXT: 'dev' }, {}))).toBe(false);
    expect(testOverridesAllowed(envWithDeployContext({ CC_TEST_MODE: '1' }, { deploy: { context: 'production' } }))).toBe(false);
    expect(testOverridesAllowed(envWithDeployContext({ CC_TEST_MODE: '1' }, { deploy: { context: 'deploy-preview' } }))).toBe(true);
  });
});
