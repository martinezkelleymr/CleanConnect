// (internal) agent-job-background: runs one agent job for up to 15 minutes (docs/04 section 5, docs/03 section 4).
//
// Documented guard exception (tests/unit/function-inventory.ts): there is no user token here. The only way in is a
// trigger that console.ts mints after its own full super_admin guard:
//   1. x-job-sig = hex HMAC-SHA256(JOB_SIGNING_SECRET, `${jobId}.${x-job-ts}`), compared in constant time;
//   2. x-job-ts no more than 60 s old and no more than 5 s in the future;
//   3. the job is read with strong consistency and runs only if its status is `queued`;
//   4. it is flipped to `running` once with a conditional write (onlyIfMatch); losing that race means another run
//      owns it, so this one stops.
// A missing or wrong signature, a replay or a duplicate does nothing.
//
// Kill switch (Z1, docs/06 K1 to K3 and P10): the same reader as every console route (runtime.ts killSwitchAllows:
// CONSOLE_ENABLED exactly "true" and the Blobs flag `console-flags/enabled` read with strong consistency, failing
// closed on any error). It is read right after the claim and again before every Claude call. Off → the job stops with
// its checkpoint, status:"error", error:"disabled", and a `kill_switch` audit entry. The claim comes first so a job
// stopped this way has a clear record the human can resume once the console is back on.
//
// Results are in Blobs `agent-jobs` (the caller already got 202). Error codes arrive in the job record as
// status:"error" with error:<code> (disabled, budget_reached, token_budget_exhausted, agent_busy, agent_timeout, agent_error,
// refusal, max_tokens, github_*), never as an HTTP status: this confirms docs/03 section 4 for jobs.

import type { Config } from '@netlify/functions';
import { readJsonBody } from './_lib/http';
import type { AgentRegistry } from './_lib/console/agents';
import { createAgentRegistry } from './_lib/console/agents';
import { runJob, stopDisabledJob, switchOn } from './_lib/console/agent-loop';
import { createClaudeClient } from './_lib/console/claude';
import { GitHubClient, readGitHubConfig } from './_lib/console/github';
import { claimJob, updateJob, verifyTrigger } from './_lib/console/jobs';
import type { Env, StoreName } from './_lib/console/runtime';
import { auditFor, blobsStore, envWithDeployContext, killSwitchAllows } from './_lib/console/runtime';
import type { BlobStore } from './_lib/console/common';

export interface BackgroundDeps {
  env: Env;
  store: (name: StoreName) => BlobStore;
  registry: () => AgentRegistry;
  fetch: typeof fetch;
  now: () => number;
  /**
   * Z1: the kill switch. Default: killSwitchAllows(env, store('console-flags')), the reader every console route uses.
   * Tests may inject their own; anything but `true`, or a throw, stops the job.
   */
  isEnabled?: () => Promise<boolean>;
}

const done = (status: number) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });

export function makeBackgroundHandler(deps: BackgroundDeps) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return done(405);
    let jobId: unknown;
    try {
      const body = await readJsonBody(req, 1024);
      jobId = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).jobId : undefined;
    } catch {
      return done(400);
    }
    if (!verifyTrigger(deps.env.JOB_SIGNING_SECRET, jobId, req.headers.get('x-job-ts'), req.headers.get('x-job-sig'), deps.now())) {
      return done(401);
    }
    const jobs = deps.store('agent-jobs');
    const job = await claimJob(jobs, jobId as string, deps.now());
    if (!job) return done(409); // not queued, or another run won the claim

    const audit = auditFor(deps);
    const isEnabled = deps.isEnabled ?? (() => killSwitchAllows(deps.env, deps.store('console-flags')));
    if (!(await switchOn(isEnabled))) { // Z1: after the claim, before any GitHub or Claude call
      await stopDisabledJob({ jobs, audit, now: deps.now }, job);
      return done(503);
    }

    const claude = createClaudeClient(deps.env);
    const gh = readGitHubConfig(deps.env);
    if (!claude.ok || !gh.ok) {
      const code = !claude.ok ? 'chat_not_configured' : 'github_not_configured';
      await updateJob(jobs, job.id, deps.now(), { type: 'error', text: code }, { status: 'error', error: code });
      return done(503);
    }
    await runJob({
      jobs, proposals: deps.store('proposals'), budgets: deps.store('budgets'), audit,
      client: claude.client, github: new GitHubClient(gh.config, deps.fetch), registry: deps.registry(), env: deps.env, now: deps.now,
      isEnabled,
    }, job);
    return done(202);
  };
}

let cachedRegistry: AgentRegistry | null = null;

export default async (req: Request, context?: unknown): Promise<Response> => {
  if (!cachedRegistry) cachedRegistry = createAgentRegistry((await import('./_generated/agents.json')).default);
  const registry = cachedRegistry;
  return makeBackgroundHandler({ env: envWithDeployContext(process.env, context), // CL-9
     store: blobsStore, registry: () => registry, fetch: (...a) => fetch(...a), now: Date.now })(req);
};

export const config: Config = { background: true };
