// The Agent Console router: /api/console/:action[/:id] (docs/04 sections 1 and 3, docs/03 section 4 "Console
// actions"). One function, so Netlify rate-limit rule 2 (30 per 60 s per IP + domain) covers all of it.
//
// Order on every request: kill switch (503 disabled) → guard(req, { role: 'super_admin' }) (getUser, role read fresh;
// no aal2 step and no console password; 401/403/503) → console cookie bound to sub and session_id
// (401 console_session_required; not on login, which mints it) →
// CSRF: X-Console-CSRF on EVERY action after login, GET included (W2-2c), plus Origin on POST (403 csrf_failed) →
// the action's Blobs limits and budgets (429) → input validation (400) → work.
//
// D15-2 tripwire: while CONSOLE_PASSWORD_STEP (cookie.ts) is false, GitHub counts as not configured even with
// GITHUB_TOKEN set (githubWritesEnabled), audited with code console_gate_incomplete.
// Read-only mode (lead, 2026-12-10): without GITHUB_TOKEN, approve and revert answer 503 github_not_configured;
// without ANTHROPIC_API_KEY, agent-job answers 503 chat_not_configured and no Claude call is made. Login, session,
// agents, job, proposal and reject keep working.
//
// Never logged or returned: the Caller (token, client, claims), the Authorization header, cookies, env values,
// GitHub or Anthropic error text.

import type { Config, Context } from '@netlify/functions';
import { guard } from './_lib/guard';
import { httpError, readJsonBody, retryAfter, withErrors } from './_lib/http';
import type { CounterStore } from './_lib/ratelimit';
import { RULES, enforce, ipSubject, peek, take, userSubject } from './_lib/ratelimit';
import type { AgentRegistry } from './_lib/console/agents';
import { createAgentRegistry } from './_lib/console/agents';
import { budgetStatus, checkBudget, readBudgetConfig } from './_lib/console/budget';
import { createClaudeClient } from './_lib/console/claude';
import { ConsoleError, UUID_RE } from './_lib/console/common';
import { CONSOLE_PASSWORD_STEP, clearCookie, csrfToken, issueSession, revokeSid } from './_lib/console/cookie';
import { DEPLOY_LIMIT, DEPLOY_WARN_AT, causesDeploy, deploysThisMonth, releaseDeploy, reserveDeploy } from './_lib/console/deploys';
import { GitHubClient, readGitHubConfig, tokenExpiresSoon } from './_lib/console/github';
import { MAX_ACTIVE_JOBS, countActiveJobs, createJob, getJob, jobView, signTrigger, updateJob, validateJobBody } from './_lib/console/jobs';
import { approveProposal, checkProposalRecord, getProposalView, lastCommitted, prepareProposal, rejectProposal, saveProposal } from './_lib/console/proposals';
import type { ConsoleDeps, Gate } from './_lib/console/runtime';
import { assertEnabled, blobsStore, defaultCounters, envWithDeployContext, passGate, reply } from './_lib/console/runtime';

const ROUTE = /^\/api\/console\/([a-z-]{1,20})(?:\/([^/]{1,64}))?\/?$/;
export const ACTIONS = ['login', 'logout', 'session', 'agents', 'agent-job', 'job', 'proposal', 'approve', 'reject', 'revert'] as const;
type Action = (typeof ACTIONS)[number];
const METHOD: Record<Action, 'GET' | 'POST'> = {
  login: 'POST', logout: 'POST', session: 'GET', agents: 'GET', 'agent-job': 'POST', job: 'GET', proposal: 'GET',
  approve: 'POST', reject: 'POST', revert: 'POST',
};
const NEEDS_ID = new Set<Action>(['job', 'proposal', 'approve', 'reject']);
const BACKGROUND_PATH = '/.netlify/functions/agent-job-background';

let cachedRegistry: AgentRegistry | null = null;
async function bundledRegistry(): Promise<AgentRegistry> {
  // The generated bundle (scripts/build-agents-json.mjs) is static deploy data, so caching its parsed form is fine.
  if (!cachedRegistry) cachedRegistry = createAgentRegistry((await import('./_generated/agents.json')).default);
  return cachedRegistry;
}

export function defaultDeps(registry: AgentRegistry, context?: unknown): ConsoleDeps {
  return {
    env: envWithDeployContext(process.env, context), // CL-9
    guard: (req) => guard(req, { role: 'super_admin' }),
    store: blobsStore,
    counters: defaultCounters,
    registry: () => registry,
    fetch: (...args) => fetch(...args),
    now: Date.now,
  };
}

function parseRoute(req: Request): { action: Action; id: string | null } {
  const m = ROUTE.exec(new URL(req.url).pathname);
  const action = m?.[1] as Action | undefined;
  if (!m || !action || !(ACTIONS as readonly string[]).includes(action)) throw httpError(404, 'not_found');
  const id = m[2] ?? null;
  if (NEEDS_ID.has(action) !== (id !== null)) throw httpError(404, 'not_found');
  if (id !== null && !UUID_RE.test(id)) throw httpError(404, 'not_found');
  return { action, id };
}

export function makeConsoleHandler(deps: ConsoleDeps) {
  return withErrors(async (req: Request, context?: Context): Promise<Response> => {
    await assertEnabled(deps);
    const { action, id } = parseRoute(req);
    if (req.method !== METHOD[action]) throw httpError(405, 'method_not_allowed', { Allow: METHOD[action] });
    const result = await deps.guard(req);
    const gate = await passGate(req, context, deps, result, { login: action === 'login' });
    switch (action) {
      case 'login': return login(deps, gate);
      case 'logout': return logout(deps, gate);
      case 'session': return session(deps, gate);
      case 'agents': return agents(deps, gate);
      case 'agent-job': return startJob(req, deps, gate);
      case 'job': return job(deps, gate, id as string);
      case 'proposal': return reply(gate, await getProposalView(deps.store('proposals'), id));
      case 'approve': return approve(req, deps, gate, id as string);
      case 'reject': return reject(req, deps, gate, id as string);
      case 'revert': return revert(deps, gate);
    }
  });
}

// ---------------------------------------------------------------- login / logout / session

/**
 * Mints the console cookie and the CSRF token for a super_admin who passed the guard (getUser, role read fresh).
 * There is no console password any more (D15 in docs/decisions.md): the request body is not read, and
 * CONSOLE_PASSWORD_HASH is ignored whether it is set or not. passGate has already checked Origin and
 * Sec-Fetch-Site. Netlify rule 2 covers the router; on top of it, a Blobs counter per verified user and per IP
 * (RULES.consoleLoginUser / consoleLoginIp) caps how often a cookie can be minted.
 * D15-5: a request with no client IP is counted under one shared subject, `ip:unknown`, never skipped.
 * D15-3: a refusal is audited once per subject and window (`login_rate_limited`), not on every refused call.
 */
async function login(deps: ConsoleDeps, gate: Gate): Promise<Response> {
  const counters = deps.counters();
  const now = deps.now();
  const userKey = userSubject(gate.userId);
  const ipKey = gate.ip ? await ipSubject(gate.ip) : UNKNOWN_IP_SUBJECT;
  for (const [rule, subject] of [[RULES.consoleLoginUser, userKey], [RULES.consoleLoginIp, ipKey]] as const) {
    const d = await take(counters, rule, subject, now);
    if (!d.allowed) {
      if (await firstInWindow(counters, `${rule.bucket}:${subject}`, d.windowEnd)) {
        await gate.audit({ event: 'login_rate_limited', userId: gate.userId, ipHash: gate.ipHash, code: rule.bucket });
      }
      throw httpError(429, 'rate_limited', retryAfter(d.retryAfterSeconds));
    }
  }
  const { session, setCookie } = issueSession(gate.secret, gate.facts, now);
  await gate.audit({ event: 'login_ok', userId: gate.userId, ipHash: gate.ipHash });
  return reply({ setCookie }, {
    csrf: csrfToken(gate.secret, session.sid),
    idle_expires_at: new Date(session.last + 30 * 60_000).toISOString(),
    absolute_expires_at: new Date(session.exp).toISOString(),
  });
}

/** D15-5: the shared login-counter subject for requests that carry no client IP. */
export const UNKNOWN_IP_SUBJECT = 'ip:unknown';

/**
 * D15-3: true the first time it is called for `id` in the window ending at `windowEnd`. One marker key per subject in
 * the `rate-limits` store, replaced with a conditional write when a new window starts, so the store does not grow.
 * A store error answers true: the audit entry is written rather than lost.
 */
async function firstInWindow(counters: CounterStore, id: string, windowEnd: number): Promise<boolean> {
  const key = `audit-once:${id}`;
  try {
    const found = await counters.read(key);
    if (found && found.record.windowEnd === windowEnd) return false;
    return await counters.write(key, { count: 1, windowEnd, lockedUntil: 0 }, found?.etag);
  } catch {
    return true;
  }
}

async function logout(deps: ConsoleDeps, gate: Gate): Promise<Response> {
  if (gate.session) await revokeSid(deps.store('console-sessions'), gate.session.sid, deps.now());
  await gate.audit({ event: 'logout', userId: gate.userId, ipHash: gate.ipHash });
  return reply(null, null, 204, { 'set-cookie': clearCookie() });
}

async function approvalsLeft(deps: ConsoleDeps, userId: string, now: number): Promise<number> {
  const d = await peek(deps.counters(), RULES.approval, userSubject(userId), now);
  return d.allowed ? Math.max(0, d.limit - d.count) : 0;
}

async function session(deps: ConsoleDeps, gate: Gate): Promise<Response> {
  const now = deps.now();
  const s = gate.session!;
  const budgets = deps.store('budgets');
  const chat = Boolean(deps.env.ANTHROPIC_API_KEY?.trim());
  const github = githubWritesEnabled(deps);
  const jobs = Boolean(deps.env.JOB_SIGNING_SECRET && Buffer.byteLength(deps.env.JOB_SIGNING_SECRET) >= 32);
  return reply(gate, {
    user_id: gate.userId,
    idle_expires_at: new Date(s.last + 30 * 60_000).toISOString(),
    absolute_expires_at: new Date(s.exp).toISOString(),
    approvals_left_today: await approvalsLeft(deps, gate.userId, now),
    approvals_per_day: RULES.approval.limit,
    deploys_this_month: await deploysThisMonth(budgets, now),
    deploy_warn_at: DEPLOY_WARN_AT,
    deploy_limit: DEPLOY_LIMIT,
    chat_configured: chat,
    github_configured: github,
    jobs_configured: chat && github && jobs,
    read_only: !(chat && github),
    budget: await budgetStatus(budgets, readBudgetConfig(deps.env), now),
  });
}

function agents(deps: ConsoleDeps, gate: Gate): Response {
  const list = deps.registry().summaries().map((a) => ({
    name: a.name, description: a.description, model: a.model, personality: a.personality, knowledge_files: a.knowledge.length,
  }));
  return reply(gate, { agents: list });
}

// ---------------------------------------------------------------- jobs

async function startJob(req: Request, deps: ConsoleDeps, gate: Gate): Promise<Response> {
  const claude = createClaudeClient(deps.env); // no client and no call when the key is unset ($0 spend)
  if (!claude.ok) { await gate.audit({ event: 'chat_not_configured', userId: gate.userId }); throw new ConsoleError(503, 'chat_not_configured'); }
  if (!githubWritesEnabled(deps)) throw new ConsoleError(503, 'github_not_configured');
  const signing = deps.env.JOB_SIGNING_SECRET;
  if (!signing || Buffer.byteLength(signing) < 32) throw new ConsoleError(503, 'jobs_not_configured');
  const registry = deps.registry();
  const body = validateJobBody(await readJsonBody(req, 16_384), (n) => registry.get(n) !== null);
  if (!body) throw httpError(400, 'invalid_input');
  const now = deps.now();
  const jobs = deps.store('agent-jobs');
  if (body.resumeJobId) {
    const old = await getJob(jobs, body.resumeJobId);
    if (!old || old.created_by !== gate.userId || old.agent !== body.agent) throw httpError(404, 'not_found');
    if (!jobView(old, now).resumable) throw new ConsoleError(409, 'invalid_transition', { data: { status: old.status } });
  }
  enforce(await take(deps.counters(), RULES.agentJob, userSubject(gate.userId), now), 'rate_limited');
  await checkBudget(deps.store('budgets'), readBudgetConfig(deps.env), now);
  // Argus budget ruling 3: at most 2 jobs at once (each runs one Claude call at a time).
  if ((await countActiveJobs(jobs, now)) >= MAX_ACTIVE_JOBS) throw httpError(429, 'rate_limited', retryAfter(60));
  const job = await createJob(jobs, { agent: body.agent, userId: gate.userId, task: body.task, ...(body.resumeJobId ? { resumeOf: body.resumeJobId } : {}) }, now);
  await gate.audit({ event: 'job_start', userId: gate.userId, agent: job.agent, jobId: job.id });
  const ts = Math.floor(now / 1000);
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-job-ts': String(ts), 'x-job-sig': signTrigger(signing, job.id, ts) },
    body: JSON.stringify({ jobId: job.id }),
  };
  const url = new URL(BACKGROUND_PATH, gate.siteOrigin).href;
  try {
    if (deps.triggerJob) await deps.triggerJob(url, init);
    else {
      const res = await deps.fetch(url, { ...init, redirect: 'error' });
      if (res.status !== 202 && !res.ok) throw new Error('trigger refused');
    }
  } catch {
    await updateJob(jobs, job.id, deps.now(), { type: 'error', text: 'trigger_failed' }, { status: 'error', error: 'trigger_failed' });
    throw httpError(503, 'retry_later', retryAfter(5));
  }
  return reply(gate, { job_id: job.id }, 202);
}

async function job(deps: ConsoleDeps, gate: Gate, id: string): Promise<Response> {
  const j = await getJob(deps.store('agent-jobs'), id);
  if (!j || j.created_by !== gate.userId) throw httpError(404, 'not_found');
  return reply(gate, jobView(j, deps.now()));
}

// ---------------------------------------------------------------- approve / reject / revert

/** D15-2: the password step is on (the constant; tests may inject deps.passwordStep). */
const passwordStepOn = (deps: ConsoleDeps): boolean => deps.passwordStep ?? CONSOLE_PASSWORD_STEP;

/** GitHub counts as configured only with a valid token config AND the password step on (D15-2 tripwire). */
function githubWritesEnabled(deps: ConsoleDeps): boolean {
  return passwordStepOn(deps) && readGitHubConfig(deps.env).ok;
}

/**
 * The only way Approve and Revert get a GitHub client. Checked before any counter, approval slot or deploy slot is
 * used and before any GitHub call. Refusals are audited; the tripwire case carries code console_gate_incomplete.
 */
async function githubClient(deps: ConsoleDeps, gate: Gate, proposalId: string | null): Promise<GitHubClient> {
  const cfg = readGitHubConfig(deps.env);
  if (!cfg.ok || !passwordStepOn(deps)) {
    await gate.audit({ event: 'github_not_configured', userId: gate.userId, proposalId, code: cfg.ok ? 'console_gate_incomplete' : null });
    throw new ConsoleError(503, 'github_not_configured');
  }
  return new GitHubClient(cfg.config, deps.fetch);
}

async function approve(req: Request, deps: ConsoleDeps, gate: Gate, id: string): Promise<Response> {
  const github = await githubClient(deps, gate, id);
  const body = await readJsonBody(req, 1024);
  const contentHash = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).content_hash : undefined;
  if (typeof contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(contentHash)) throw httpError(400, 'invalid_input');
  const proposals = deps.store('proposals');
  const view = await getProposalView(proposals, id);
  // Cheap refusals first, so a repeated or stale click never uses an approval or a deploy slot.
  if (view.status === 'committed') throw new ConsoleError(409, 'already_committed', { data: { commit_sha: view.commit_sha, commit_url: view.commit_url } });
  if (view.status !== 'pending' && view.status !== 'committing') throw new ConsoleError(409, 'invalid_transition', { data: { status: view.status } });
  if (contentHash !== view.content_hash) throw new ConsoleError(409, 'proposal_changed');
  // Z6: re-hash the stored record and check its diffs before taking an approval or a deploy slot.
  await checkProposalRecord(proposals, { id, contentHash, userId: gate.userId }, gate.audit);

  const now = deps.now();
  const counters = deps.counters();
  const subject = userSubject(gate.userId);
  enforce(await peek(counters, RULES.approval, subject, now), 'approvals_exhausted');
  const budgets = deps.store('budgets');
  const deploys = causesDeploy(view.files.map((f) => f.path));
  if (deploys) await reserveDeploy(budgets, now);
  let result;
  try {
    enforce(await take(counters, RULES.approval, subject, now), 'approvals_exhausted');
    result = await approveProposal(proposals, github, { id, contentHash, userId: gate.userId }, gate.audit, now);
  } catch (err) {
    if (deploys) await releaseDeploy(budgets, now).catch(() => undefined);
    throw err;
  }
  const expiring = tokenExpiresSoon(github.tokenExpiresAt, now);
  if (expiring) await gate.audit({ event: 'github_token_expiring', userId: gate.userId });
  return reply(gate, {
    commit_sha: result.commit_sha,
    commit_url: result.commit_url,
    already_committed: result.already_committed,
    approvals_left_today: await approvalsLeft(deps, gate.userId, now),
    deploys_this_month: await deploysThisMonth(budgets, now),
    github_token_expires_soon: expiring,
  });
}

async function reject(req: Request, deps: ConsoleDeps, gate: Gate, id: string): Promise<Response> {
  const body = await readJsonBody(req, 4096);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'invalid_input');
  const reason = (body as Record<string, unknown>).reason;
  const out = await rejectProposal(deps.store('proposals'), { id, userId: gate.userId, reason }, gate.audit, deps.now());
  return reply(gate, out);
}

/** "Revert last agent commit": a NEW proposal restoring the parent's version of the paths; it needs Approve too. */
async function revert(deps: ConsoleDeps, gate: Gate): Promise<Response> {
  const github = await githubClient(deps, gate, null);
  const proposals = deps.store('proposals');
  const last = await lastCommitted(proposals);
  if (!last || !last.state.commit_sha) throw httpError(404, 'not_found');
  const { files } = await github.revertFiles(last.state.commit_sha, last.proposal.files.map((f) => f.path));
  if (files.length === 0) throw new ConsoleError(409, 'invalid_transition', { data: { status: 'nothing_to_revert' } });
  const subject = last.proposal.summary.split('\n')[0]!.slice(0, 50);
  const prepared = await prepareProposal({
    summary: `Revert "${subject}"\n\nRestores the files changed by Agent Console proposal ${last.proposal.id} (commit ${last.state.commit_sha}).`,
    files: files.map((f) => ({ path: f.path, action: f.action, content: f.content })),
    agent: last.proposal.agent, modelId: last.proposal.model_id,
    source: { kind: 'revert', id: last.proposal.id }, userId: gate.userId,
    reverts: { proposal_id: last.proposal.id, commit_sha: last.state.commit_sha },
  }, github, deps.now());
  if (!prepared.ok) throw new ConsoleError(409, 'invalid_transition', { details: prepared.errors });
  const saved = await saveProposal(proposals, prepared, gate.audit, deps.now());
  await gate.audit({ event: 'revert', userId: gate.userId, proposalId: saved.id, commitSha: last.state.commit_sha });
  return reply(gate, { proposal_id: saved.id }, 201);
}

export default async (req: Request, context: Context): Promise<Response> =>
  makeConsoleHandler(defaultDeps(await bundledRegistry(), context))(req, context);

export const config: Config = {
  path: ['/api/console/:action', '/api/console/:action/:id'],
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] }, // Netlify rule 2
};
