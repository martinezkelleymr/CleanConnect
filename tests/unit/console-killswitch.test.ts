// @vitest-environment node
// The console kill switch (docs/04 section 3.5, docs/06 rows K1, K2, K3, P10 and findings Z1, Z5, Z6, CL-15).
//   Z1: a background job reads the switch (CONSOLE_ENABLED exactly "true" + the Blobs flag `console-flags/enabled`,
//       strong consistency, fail closed) right after the claim and before every Claude call.
//   Z5: a Blobs error while reading the switch on a console route fails closed (503 disabled).
//   Z6: a corrupt stored proposal is refused before it uses one of the day's approvals or a deploy slot.
//   CL-15: the step-0 gate reads the cookie secret under the name CONSOLE_COOKIE_SECRET, and no other.
// Tessa's loopback mocks stand in for GitHub and Anthropic. No real Supabase, Claude or GitHub call.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { start as startGithub, type GithubMock } from '../mocks/github-api';
import { start as startAnthropic, proposeChange, text, type AnthropicMock, type StreamScenario } from '../mocks/anthropic-sse';
import { ADMIN_ID, ConsoleClient, JOB_SECRET, SITE, createHarness, type Harness } from '../support/console-harness';
import { makeBackgroundHandler } from '../../netlify/functions/agent-job-background';
import { MAX_ACTIVE_JOBS, STALL_MS, TRIGGER_MAX_AGE_S, TRIGGER_MAX_SKEW_S, createJob, jobView, signTrigger, verifyTrigger,
  type JobRecord } from '../../netlify/functions/_lib/console/jobs';
import { createMemoryStore, type BlobStore } from '../../netlify/functions/_lib/console/common';
import type { AuditEntry } from '../../netlify/functions/_lib/console/audit';
import type { Env, StoreName } from '../../netlify/functions/_lib/console/runtime';
import { killSwitchAllows } from '../../netlify/functions/_lib/console/runtime';
import { GitHubClient, readGitHubConfig } from '../../netlify/functions/_lib/console/github';
import { prepareProposal, saveProposal } from '../../netlify/functions/_lib/console/proposals';

const SEED = { 'src/pages/home.ts': 'export const home = 1;\n', 'docs/notes.md': '# Notes\n' };
const AGENT = 'pwa-mobile-expert';
let gh: GithubMock;
let ai: AnthropicMock;
beforeAll(async () => { gh = await startGithub(0, { files: SEED }); ai = await startAnthropic(0); });
afterAll(async () => { await gh.close(); await ai.close(); });
beforeEach(() => { gh.reset(); ai.reset(); });

const full = (env?: Env) => createHarness({ githubUrl: gh.url, githubRepo: `${gh.owner}/${gh.repo}`, anthropicUrl: ai.url, env, passwordStep: true }); // the GitHub write path (D15-2 seam)
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

/** Step 1 of a job: read a file (a tool call that keeps the job going), so a step 2 would follow. */
const readNotes = (): StreamScenario => ({
  kind: 'stream', text: 'Reading the notes.', toolUses: [{ name: 'read_file', input: { path: 'docs/notes.md' } }], stopReason: 'tool_use',
});
/** What step 2 would answer if it ran: a proposal. It must never be requested while the switch is off. */
const step2Proposal = () => proposeChange({ summary: 'Docs tweak', files: [{ path: 'docs/notes.md', action: 'update', content: '# Notes (edited)\n' }] });

/** A `console-flags` store whose `enabled` key answers what `read()` says, or throws when it returns an Error. */
function flagStore(read: () => unknown): BlobStore & { reads: number } {
  const base = createMemoryStore();
  const s = {
    ...base,
    reads: 0,
    async get(key: string, opts: Parameters<BlobStore['get']>[1]) {
      if (key !== 'enabled') return base.get(key, opts);
      s.reads++;
      const v = read();
      if (v instanceof Error) throw v;
      return v;
    },
  };
  return s;
}

const jobRecord = async (h: Harness, id: string) => (await h.deps.store('agent-jobs').get(`j/${id}`, { type: 'json' })) as JobRecord;
const checkpoint = async (h: Harness, id: string) =>
  (await h.deps.store('agent-jobs').get(`c/${id}`, { type: 'json' })) as { messages: Array<{ role: string }> } | null;
async function auditEntries(h: Harness): Promise<AuditEntry[]> {
  const store = h.deps.store('audit');
  const { blobs } = await store.list();
  return Promise.all(blobs.map(async (b) => (await store.get(b.key, { type: 'json' })) as AuditEntry));
}
async function proposalKeys(h: Harness): Promise<string[]> {
  return (await h.deps.store('proposals').list({ prefix: 'p/' })).blobs.map((b) => b.key);
}

/** A queued job and a background handler built on the harness stores, with an optional injected switch. */
async function queuedJob(h: Harness, opts: { isEnabled?: () => Promise<boolean> } = {}) {
  const job = await createJob(h.deps.store('agent-jobs'), { agent: AGENT, userId: ADMIN_ID, task: 'Edit the notes' }, Date.now());
  const background = makeBackgroundHandler({
    env: h.deps.env, store: h.deps.store, registry: () => h.registry, fetch: (...a) => fetch(...a), now: Date.now,
    ...(opts.isEnabled ? { isEnabled: opts.isEnabled } : {}),
  });
  const ts = Math.floor(Date.now() / 1000);
  const run = () => background(new Request(`${SITE}/.netlify/functions/agent-job-background`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-job-ts': String(ts), 'x-job-sig': signTrigger(JOB_SECRET, job.id, ts) },
    body: JSON.stringify({ jobId: job.id }),
  }));
  return { job, run };
}

function expectStoppedByKillSwitch(job: JobRecord, entries: AuditEntry[], steps: number) {
  expect(job.status).toBe('error');
  expect(job.error).toBe('disabled');
  const kill = entries.filter((e) => e.event === 'kill_switch' && e.job_id === job.id);
  expect(kill).toHaveLength(1);
  expect(kill[0]).toMatchObject({ code: 'job_stopped', user_id: ADMIN_ID, agent: AGENT, counts: { steps } });
  expect(entries.filter((e) => e.event === 'job_end' && e.job_id === job.id).map((e) => e.code)).toEqual(['disabled']);
}

describe('Z1: a background job honors the kill switch', () => {
  it('the Blobs flag turned off after step 1: no second Claude call, error `disabled`, checkpoint and audit', async () => {
    const h = await full();
    // The lead flips the flag while step 1 is running: off from the first Claude call on.
    const flags = flagStore(() => (ai.calls.length >= 1 ? false : null));
    h.stores.set('console-flags', flags);
    const c = new ConsoleClient(h);
    expect((await c.login()).status).toBe(200);
    ai.enqueue(readNotes(), step2Proposal());
    const r = await c.send('POST', '/api/console/agent-job', { agent: AGENT, task: 'Edit the notes' });
    expect(r.status).toBe(202);
    const { job_id } = (await json(r)) as { job_id: string };
    await Promise.all(h.jobRuns);

    expect(ai.calls).toHaveLength(1); // step 2 never asked Claude
    const job = await jobRecord(h, job_id);
    expect(job.steps).toBe(1);
    expectStoppedByKillSwitch(job, await auditEntries(h), 1);
    // The checkpoint holds the task, step 1's answer and its tool result, so the job can be resumed later.
    expect((await checkpoint(h, job_id))?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(await proposalKeys(h)).toEqual([]);
    // The console routes are off too: polling the job is 503 disabled.
    const poll = await c.send('GET', `/api/console/job/${job_id}`);
    expect([poll.status, (await json(poll)).error]).toEqual([503, 'disabled']);
  });

  it('a Blobs read error right after the claim stops the job before any GitHub or Claude call', async () => {
    const h = await full();
    h.stores.set('console-flags', flagStore(() => new Error('blobs unavailable')));
    ai.enqueue(readNotes(), step2Proposal());
    const { job, run } = await queuedJob(h);
    const res = await run();
    expect(res.status).toBe(503);
    expect(ai.calls).toHaveLength(0);
    expect(gh.calls).toHaveLength(0);
    const stored = await jobRecord(h, job.id);
    expect(stored.steps).toBe(0);
    expectStoppedByKillSwitch(stored, await auditEntries(h), 0);
    // The starting history is the checkpoint, so a resume keeps the original task.
    expect((await checkpoint(h, job.id))?.messages.map((m) => m.role)).toEqual(['user']);
  });

  it('a Blobs read error before step 2 stops the job after one Claude call', async () => {
    const h = await full();
    h.stores.set('console-flags', flagStore(() => (ai.calls.length >= 1 ? new Error('blobs unavailable') : null)));
    ai.enqueue(readNotes(), step2Proposal());
    const { job, run } = await queuedJob(h);
    expect((await run()).status).toBe(202);
    expect(ai.calls).toHaveLength(1);
    expectStoppedByKillSwitch(await jobRecord(h, job.id), await auditEntries(h), 1);
    expect(await proposalKeys(h)).toEqual([]);
  });

  it('the switch is read after the claim and before every Claude call (here: 1 + 2 reads for a two-step job)', async () => {
    const h = await full();
    let reads = 0;
    const isEnabled = async () => { reads++; return true; };
    ai.enqueue(readNotes(), step2Proposal());
    const { job, run } = await queuedJob(h, { isEnabled });
    expect((await run()).status).toBe(202);
    expect(ai.calls).toHaveLength(2);
    expect(reads).toBe(3);
    expect((await jobRecord(h, job.id)).status).toBe('proposal_ready');
  });

  it('an injected switch that throws, or answers anything but `true`, stops the job (fail closed)', async () => {
    for (const isEnabled of [
      async () => { throw new Error('flag read failed'); },
      async () => 'true' as unknown as boolean,
      async () => 1 as unknown as boolean,
      async () => false,
    ]) {
      const h = await full();
      ai.reset();
      ai.enqueue(readNotes(), step2Proposal());
      const { job, run } = await queuedJob(h, { isEnabled });
      expect((await run()).status).toBe(503);
      expect(ai.calls).toHaveLength(0);
      expectStoppedByKillSwitch(await jobRecord(h, job.id), await auditEntries(h), 0);
    }
  });

  it('K1 in the job: CONSOLE_ENABLED that is not exactly "true" stops it with the default reader', async () => {
    for (const value of [' true', 'TRUE', '1', 'true\n']) {
      const h = await full({ CONSOLE_ENABLED: value });
      ai.reset();
      ai.enqueue(readNotes(), step2Proposal());
      const { job, run } = await queuedJob(h);
      expect((await run()).status).toBe(503);
      expect(ai.calls).toHaveLength(0);
      expect((await jobRecord(h, job.id)).error).toBe('disabled');
    }
  });

  it('with the switch on, a job is unchanged: the default reader reads the Blobs flag with strong consistency', async () => {
    const h = await full();
    const flags = flagStore(() => null); // no key: on
    const seen: unknown[] = [];
    const get = flags.get.bind(flags);
    flags.get = async (key, opts) => { seen.push(opts); return get(key, opts); };
    h.stores.set('console-flags', flags);
    ai.enqueue(readNotes(), step2Proposal());
    const { job, run } = await queuedJob(h);
    expect((await run()).status).toBe(202);
    expect((await jobRecord(h, job.id)).status).toBe('proposal_ready');
    expect(flags.reads).toBe(3);
    expect(seen.every((o) => (o as { consistency?: string }).consistency === 'strong')).toBe(true);
  });
});

describe('Z5 / K2: the kill switch on console routes fails closed', () => {
  it('a Blobs error while reading the flag is 503 disabled on the router, login and chat, before the guard', async () => {
    const h = await full();
    h.stores.set('console-flags', flagStore(() => new Error('blobs unavailable')));
    h.who = 'anon'; // the guard would answer 401: a 503 proves the switch ran first
    const c = new ConsoleClient(h);
    for (const [method, path, body] of [
      ['GET', '/api/console/session', undefined],
      ['GET', '/api/console/agents', undefined],
      ['POST', '/api/console/login', { password: 'x' }],
      ['POST', '/api/agent-chat', { agent: AGENT, messages: [{ role: 'user', content: 'hi' }] }],
    ] as const) {
      const r = await c.send(method, path, body);
      expect([path, r.status, (await json(r)).error]).toEqual([path, 503, 'disabled']);
      expect(r.headers.get('retry-after')).toBe('60');
    }
    expect(ai.calls).toHaveLength(0);
  });

  it('the flag reads as on only when absent, true or {enabled:true}; every other value is off', async () => {
    const cases: Array<[unknown, boolean]> = [
      [null, true], [true, true], [{ enabled: true }, true],
      [false, false], [{ enabled: false }, false], [0, false], [1, false], ['true', false], ['off', false], [[], false], [{}, false],
      [{ enabled: 'true' }, false],
    ];
    for (const [value, on] of cases) {
      const h = await full();
      h.stores.set('console-flags', flagStore(() => value));
      h.who = 'anon';
      const r = await new ConsoleClient(h).send('GET', '/api/console/session');
      // On: the guard runs next and refuses the anonymous caller (401). Off: 503 disabled.
      expect([JSON.stringify(value), r.status]).toEqual([JSON.stringify(value), on ? 401 : 503]);
      expect(await killSwitchAllows(h.deps.env, h.deps.store('console-flags'))).toBe(on);
    }
  });

  it('K1: CONSOLE_ENABLED must be exactly "true" (unset, empty, "TRUE", "1", " true" are off), with no Blobs read', async () => {
    for (const value of [undefined, '', 'TRUE', '1', ' true', 'true ', 'false']) {
      const h = await full({ CONSOLE_ENABLED: value });
      const flags = flagStore(() => null);
      h.stores.set('console-flags', flags);
      h.who = 'anon';
      const r = await new ConsoleClient(h).send('GET', '/api/console/session');
      expect([String(value), r.status, (await json(r)).error]).toEqual([String(value), 503, 'disabled']);
      expect(flags.reads).toBe(0);
    }
  });
});

describe('CL-15: the step-0 gate reads the cookie secret as CONSOLE_COOKIE_SECRET only', () => {
  it('the old name alone, or a short secret, keeps the console off (503 disabled)', async () => {
    const long = 's'.repeat(48);
    for (const env of [
      { CONSOLE_COOKIE_SECRET: undefined, CONSOLE_SESSION_SECRET: long },
      { CONSOLE_COOKIE_SECRET: 'short' },
    ]) {
      const h = await full(env);
      h.who = 'anon';
      const r = await new ConsoleClient(h).send('GET', '/api/console/session');
      expect([r.status, (await json(r)).error]).toEqual([503, 'disabled']);
    }
    const ok = await full({ CONSOLE_COOKIE_SECRET: long });
    ok.who = 'anon';
    expect((await new ConsoleClient(ok).send('GET', '/api/console/session')).status).toBe(401);
  });
});

describe('Z6: a corrupt stored proposal uses no approval and no deploy slot', () => {
  async function seed(h: Harness) {
    const cfg = readGitHubConfig(h.deps.env);
    if (!cfg.ok) throw new Error('github config');
    const prepared = await prepareProposal({ summary: 'Change home', files: [{ path: 'src/pages/home.ts', action: 'update', content: 'export const home = 2;\n' }],
      agent: AGENT, modelId: 'claude-sonnet-5-5', source: { kind: 'job', id: '00000000-0000-4000-8000-00000000b001' }, userId: ADMIN_ID },
    new GitHubClient(cfg.config));
    if (!prepared.ok) throw new Error(prepared.errors.join());
    return saveProposal(h.deps.store('proposals'), prepared, null);
  }

  for (const [label, tamper, code] of [
    ['content changed after hashing', (p: Record<string, unknown>) => { (p.files as Array<{ content: string }>)[0]!.content = 'export const home = 3;\n'; }, 'proposal_changed'],
    ['diffs removed', (p: Record<string, unknown>) => { delete p.diffs; }, 'diff_incomplete'],
  ] as const) {
    it(`${label} → 409 ${code}; approvals and deploys unchanged; one approve_failed entry; no commit`, async () => {
      const h = await full();
      const c = new ConsoleClient(h);
      await c.login();
      const { id, content_hash } = await seed(h);
      const store = h.deps.store('proposals');
      const record = (await store.get(`p/${id}`, { type: 'json' })) as Record<string, unknown>;
      tamper(record);
      await store.setJSON(`p/${id}`, record);

      const before = await json(await c.send('GET', '/api/console/session'));
      const r = await c.send('POST', `/api/console/approve/${id}`, { content_hash });
      expect([r.status, (await json(r)).error]).toEqual([409, code]);
      const after = await json(await c.send('GET', '/api/console/session'));
      expect(after.approvals_left_today).toBe(before.approvals_left_today);
      expect(after.approvals_left_today).toBe(5);
      expect(after.deploys_this_month).toBe(before.deploys_this_month);
      expect(gh.commitsCreated()).toBe(0);
      const failed = (await auditEntries(h)).filter((e) => e.event === 'approve_failed' && e.proposal_id === id);
      expect(failed.map((e) => e.code)).toEqual([code]);
    });
  }
});

describe('Lloyd: a job stuck in `queued` is stalled, resumable and not counted as active', () => {
  it('jobView: queued for more than STALL_MS is `stalled` and resumable; a fresh one stays `queued`', async () => {
    const store = createMemoryStore();
    const t0 = Date.now();
    const job = await createJob(store, { agent: AGENT, userId: ADMIN_ID, task: 'Edit the notes' }, t0);
    expect(jobView(job, t0 + 60_000)).toMatchObject({ status: 'queued', resumable: false });
    expect(jobView(job, t0 + STALL_MS + 1)).toMatchObject({ status: 'stalled', resumable: true });
  });

  it('a stalled queued job can never start later: its trigger is refused long before STALL_MS', async () => {
    expect(STALL_MS).toBeGreaterThan((TRIGGER_MAX_AGE_S + TRIGGER_MAX_SKEW_S) * 1000);
    const t0 = Date.now();
    const id = '00000000-0000-4000-8000-00000000d001';
    const ts = Math.floor(t0 / 1000);
    const sig = signTrigger(JOB_SECRET, id, ts);
    expect(verifyTrigger(JOB_SECRET, id, String(ts), sig, t0)).toBe(true);
    expect(verifyTrigger(JOB_SECRET, id, String(ts), sig, t0 + STALL_MS)).toBe(false);
  });

  it(`${MAX_ACTIVE_JOBS} stuck queued jobs no longer block a new job (fresh ones still do: 429)`, async () => {
    const h = await full();
    const c = new ConsoleClient(h);
    await c.login();
    const jobs = h.deps.store('agent-jobs');
    const stuckAt = Date.now() - STALL_MS - 60_000;
    for (let i = 0; i < MAX_ACTIVE_JOBS; i++) await createJob(jobs, { agent: AGENT, userId: ADMIN_ID, task: `Stuck ${i}` }, stuckAt);
    ai.enqueue(text('Nothing to change.'));
    const r = await c.send('POST', '/api/console/agent-job', { agent: AGENT, task: 'Edit the notes' });
    expect(r.status).toBe(202);
    await Promise.all(h.jobRuns);

    // The cap itself still holds for jobs that are really active.
    const h2 = await full();
    const c2 = new ConsoleClient(h2);
    await c2.login();
    const jobs2 = h2.deps.store('agent-jobs');
    for (let i = 0; i < MAX_ACTIVE_JOBS; i++) await createJob(jobs2, { agent: AGENT, userId: ADMIN_ID, task: `Fresh ${i}` }, Date.now());
    const blocked = await c2.send('POST', '/api/console/agent-job', { agent: AGENT, task: 'Edit the notes' });
    expect([blocked.status, (await json(blocked)).error]).toEqual([429, 'rate_limited']);
  });

  it('resuming a stalled queued job runs a new job that keeps the original task', async () => {
    const h = await full();
    const c = new ConsoleClient(h);
    await c.login();
    const stuck = await createJob(h.deps.store('agent-jobs'), { agent: AGENT, userId: ADMIN_ID, task: 'Fix the typo in the notes heading' },
      Date.now() - STALL_MS - 60_000);
    const view = await json(await c.send('GET', `/api/console/job/${stuck.id}`));
    expect([view.status, view.resumable]).toEqual(['stalled', true]);
    ai.enqueue(text('Done.'));
    const r = await c.send('POST', '/api/console/agent-job', { agent: AGENT, task: 'Continue the previous job.', resume_job_id: stuck.id });
    expect(r.status).toBe(202);
    await Promise.all(h.jobRuns);
    expect(ai.calls).toHaveLength(1);
    const first = JSON.stringify((ai.calls[0]!.body as { messages: unknown[] }).messages[0]);
    expect(first).toContain('Fix the typo in the notes heading');
    expect(first).toContain('Continue the previous job.');
  });
});

// Keep the store-name type in use so a renamed store breaks this file at compile time.
const _flagsStoreName: StoreName = 'console-flags';
void _flagsStoreName;
