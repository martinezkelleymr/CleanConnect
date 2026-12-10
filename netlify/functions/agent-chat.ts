// POST /api/agent-chat: one streamed chat turn with an agent (docs/04 section 4, docs/03 section 4).
// Netlify rate-limit rule 1: 10 requests per 60 s per IP + domain.
//
// Order: kill switch (503 disabled) → POST only → guard(req, { role: 'super_admin' }) (getUser, role fresh, aal2 +
// totp + verified factor) → console cookie (401) → X-Console-CSRF + Origin (403 csrf_failed) → ANTHROPIC_API_KEY set?
// (503 chat_not_configured: no client is built and nothing is spent) → 30 chat turns per hour per user (429
// rate_limited) → budget flag and daily budget (429 budget_reached / token_budget_exhausted, before any Claude call)
// → body validation (400 invalid_input) → stream.
//
// The answer is `200 text/event-stream`: data:{"text":…} … then data:{"done":true,"stop_reason":…}, or
// data:{"error":"budget_reached"|"agent_busy"|"agent_timeout"|"agent_error"} (in-band; docs/03 section 4). Chat has
// no tools: proposals come only from background jobs. Thinking and upstream error text never reach the browser.

import type { Config, Context } from '@netlify/functions';
import { guard } from './_lib/guard';
import { httpError, readJsonBody, withErrors } from './_lib/http';
import { RULES, enforce, take, userSubject } from './_lib/ratelimit';
import type { AgentRegistry } from './_lib/console/agents';
import { createAgentRegistry } from './_lib/console/agents';
import { blockUntilNextMonth, checkBudget, estimateInputTokens, readBudgetConfig, recordUsageSafe, worstCase } from './_lib/console/budget';
import { SSE_HEADERS, buildParams, createClaudeClient, streamChat, validateChatBody } from './_lib/console/claude';
import { ConsoleError } from './_lib/console/common';
import type { ConsoleDeps } from './_lib/console/runtime';
import { assertEnabled, blobsStore, defaultCounters, envWithDeployContext, passGate } from './_lib/console/runtime';

/** The body cap: 40 messages of up to 8,000 characters (64,000 in total) plus JSON overhead. */
export const CHAT_BODY_MAX_BYTES = 96_000;

let cachedRegistry: AgentRegistry | null = null;
async function bundledRegistry(): Promise<AgentRegistry> {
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

export function makeChatHandler(deps: ConsoleDeps) {
  return withErrors(async (req: Request, context?: Context): Promise<Response> => {
    await assertEnabled(deps);
    if (req.method !== 'POST') throw httpError(405, 'method_not_allowed', { Allow: 'POST' });
    const gate = await passGate(req, context, deps, await deps.guard(req));

    const claude = createClaudeClient(deps.env);
    if (!claude.ok) {
      await gate.audit({ event: 'chat_not_configured', userId: gate.userId });
      throw new ConsoleError(503, 'chat_not_configured');
    }
    enforce(await take(deps.counters(), RULES.chatMessage, userSubject(gate.userId), deps.now()), 'rate_limited');
    const budgets = deps.store('budgets');
    await checkBudget(budgets, readBudgetConfig(deps.env), deps.now());

    const registry = deps.registry();
    const body = validateChatBody(await readJsonBody(req, CHAT_BODY_MAX_BYTES), registry);
    if (!body) throw httpError(400, 'invalid_input');
    const agent = registry.get(body.agent)!;
    const params = buildParams({ registry, agent, messages: body.messages, mode: 'chat' });
    const estimatedInputTokens = estimateInputTokens(params);
    // Argus ruling 3: refuse when today's spend plus this call's worst case would pass the daily limit.
    await checkBudget(budgets, readBudgetConfig(deps.env), deps.now(), worstCase(params.max_tokens, estimatedInputTokens));
    await gate.audit({ event: 'chat', userId: gate.userId, agent: agent.name, counts: { messages: body.messages.length } });

    const stream = streamChat(claude.client, params, {
      estimatedInputTokens,
      onUsage: async (usage, served) => { await recordUsageSafe(budgets, usage, agent.modelId, served, deps.now(), gate.audit); },
      onBudgetError: async () => { await blockUntilNextMonth(budgets, gate.audit, { userId: gate.userId }, deps.now()); },
      onError: async (code) => { await gate.audit({ event: 'chat', userId: gate.userId, agent: agent.name, code }); },
    });
    const headers = new Headers(SSE_HEADERS);
    if (gate.setCookie) headers.append('set-cookie', gate.setCookie);
    return new Response(stream, { status: 200, headers });
  });
}

export default async (req: Request, context: Context): Promise<Response> =>
  makeChatHandler(defaultDeps(await bundledRegistry(), context))(req, context);

export const config: Config = {
  path: '/api/agent-chat',
  method: 'POST',
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] }, // Netlify rule 1
};
