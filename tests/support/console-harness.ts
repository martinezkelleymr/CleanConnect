// Test harness for the Agent Console functions (console.ts, agent-chat.ts, agent-job-background.ts): memory Blobs
// stores, an in-memory rate-limit store, a fake guard per persona and a cookie jar. Used by the Vitest function tests
// and by tests/e2e/console.spec.ts (which routes /api/console/* and /api/agent-chat into these handlers).
// No real Supabase, Claude or GitHub call: GitHub and Anthropic point at Tessa's loopback mocks (CC_TEST_MODE=1 with
// a 'dev' deploy context, CL-9).
import type { RoleResult } from '../../netlify/functions/_lib/guard';
import type { CounterRecord, CounterStore } from '../../netlify/functions/_lib/ratelimit';
import { createMemoryStore, type BlobStore } from '../../netlify/functions/_lib/console/common';
import { createAgentRegistry, type AgentRegistry } from '../../netlify/functions/_lib/console/agents';
import type { ConsoleDeps, Env, StoreName } from '../../netlify/functions/_lib/console/runtime';
import { makeConsoleHandler } from '../../netlify/functions/console';
import { makeChatHandler } from '../../netlify/functions/agent-chat';
import { makeBackgroundHandler } from '../../netlify/functions/agent-job-background';

export const SITE = 'http://localhost:4174';
export const ADMIN_ID = '00000000-0000-4000-8000-0000000000f1';
export const SESSION_ID = '00000000-0000-4000-8000-00000000aa01';
export const COOKIE_SECRET = 'c'.repeat(48);
export const JOB_SECRET = 'j'.repeat(48);

export type Who = 'admin' | 'customer' | 'anon';

export const AGENTS_BUNDLE = {
  version: 1,
  skills: {},
  agents: [
    { name: 'pwa-mobile-expert', description: 'Front end and PWA.', model: 'sonnet', model_id: 'claude-sonnet-5-5', personality: 'Thinks in thumbs and offline first.',
      skills: [], prompt: 'You are Piper.', knowledge: { files: [{ path: 'knowledge/pwa/docs/a.md', kind: 'docs', size: 5 }], docs: [{ path: 'knowledge/pwa/docs/a.md', text: 'PWA notes' }] } },
    { name: 'security-expert', description: 'Threat modeling and reviews.', model: 'opus', personality: 'Assumes breach.', skills: [], prompt: 'You are Argus.', knowledge: { files: [], docs: [] } },
  ],
};

export function memoryCounters(): CounterStore {
  const data = new Map<string, { record: CounterRecord; etag: string }>();
  let n = 0;
  return {
    async read(key) { const e = data.get(key); return e ? { record: { ...e.record }, etag: e.etag } : null; },
    async write(key, record, etag) {
      const cur = data.get(key);
      if (etag === undefined ? cur !== undefined : cur?.etag !== etag) return false;
      data.set(key, { record: { ...record }, etag: `e${++n}` });
      return true;
    },
  };
}

/** The guard's answer for each persona (the real guard is tested in Vera's suite). */
export function fakeGuard(who: () => Who, requireBearer = true): (req: Request) => Promise<RoleResult> {
  return async (req) => {
    const w = who();
    if (w === 'anon' || (requireBearer && !req.headers.get('authorization'))) return { ok: false, status: 401, code: 'no_token' };
    if (w === 'customer') return { ok: false, status: 403, code: 'forbidden' };
    return { ok: true, caller: { userId: ADMIN_ID, sessionId: SESSION_ID, role: 'super_admin' } as never };
  };
}

export interface HarnessOptions {
  githubUrl?: string;
  githubRepo?: string;
  githubToken?: string;
  anthropicUrl?: string;
  anthropicKey?: string;
  env?: Env;
  now?: () => number;
  /** The site origin (URL env). */
  site?: string;
  /** E2E builds have no Supabase project, so the browser sends no Bearer token; the fake guard then trusts `who`. */
  requireBearer?: boolean;
  /** Replaces the fake guard, e.g. with the real `guard` over a mocked supabase-js (console-aal1.test.ts). */
  guard?: ConsoleDeps['guard'];
  /**
   * Stands in for CONSOLE_PASSWORD_STEP (D15-2 tripwire, false in production). Unset = the production constant, so
   * Approve, Revert and job starts answer 503 github_not_configured. Tests of the GitHub write path set it to true.
   */
  passwordStep?: boolean;
}

export interface Harness {
  deps: ConsoleDeps;
  stores: Map<StoreName, BlobStore>;
  registry: AgentRegistry;
  who: Who;
  console: (req: Request) => Promise<Response>;
  chat: (req: Request) => Promise<Response>;
  background: (req: Request) => Promise<Response>;
  /** Background runs started by agent-job (awaitable in tests). */
  jobRuns: Promise<Response>[];
}

export async function createHarness(o: HarnessOptions = {}): Promise<Harness> {
  const stores = new Map<StoreName, BlobStore>();
  const store = (name: StoreName) => {
    let s = stores.get(name);
    if (!s) { s = createMemoryStore(); stores.set(name, s); }
    return s;
  };
  const counters = memoryCounters();
  const registry = createAgentRegistry(AGENTS_BUNDLE);
  const env: Env = {
    URL: o.site ?? SITE,
    CONSOLE_ENABLED: 'true',
    CONSOLE_COOKIE_SECRET: COOKIE_SECRET,
    JOB_SIGNING_SECRET: JOB_SECRET,
    CC_TEST_MODE: '1',
    CONTEXT: 'dev',
    ...(o.githubUrl ? { GITHUB_API_URL: o.githubUrl, GITHUB_TOKEN: o.githubToken ?? 'mock-github-token-for-tests', GITHUB_REPO: o.githubRepo ?? 'cleanconnect-test/CleanConnect' } : {}),
    ...(o.anthropicUrl ? { ANTHROPIC_BASE_URL: o.anthropicUrl, ANTHROPIC_API_KEY: o.anthropicKey ?? 'mock-anthropic-key-for-tests' } : {}),
    ...o.env,
  };
  const h = { who: 'admin' as Who } as Harness;
  const now = o.now ?? Date.now;
  const background = makeBackgroundHandler({ env, store, registry: () => registry, fetch: (...a) => fetch(...a), now });
  const deps: ConsoleDeps = {
    env,
    guard: o.guard ?? fakeGuard(() => h.who, o.requireBearer ?? true),
    store,
    counters: () => counters,
    registry: () => registry,
    fetch: (...a) => fetch(...a),
    now,
    triggerJob: async (url, init) => { h.jobRuns.push(background(new Request(url, init))); },
    ...(o.passwordStep !== undefined ? { passwordStep: o.passwordStep } : {}),
  };
  return Object.assign(h, {
    deps, stores, registry,
    console: makeConsoleHandler(deps),
    chat: makeChatHandler(deps),
    background,
    jobRuns: [],
  });
}

/** A browser-like client: Bearer token, same-origin headers, a cookie jar and the CSRF token from login. */
export class ConsoleClient {
  cookie = '';
  csrf: string | null = null;
  /** The Bearer token this browser sends (the fake guard ignores its value; the real guard verifies it). */
  token = 'test-token';
  constructor(private readonly h: Harness) {}

  request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Request {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, 'sec-fetch-site': 'same-origin', ...(method !== 'GET' ? { origin: SITE } : {}), ...extra };
    if (this.cookie) headers.cookie = this.cookie;
    if (this.csrf) headers['x-console-csrf'] = this.csrf;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return new Request(`${SITE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  async send(method: string, path: string, body?: unknown, extra?: Record<string, string>): Promise<Response> {
    const req = this.request(method, path, body, extra);
    const res = path.startsWith('/api/agent-chat') ? await this.h.chat(req) : await this.h.console(req);
    const set = res.headers.get('set-cookie');
    if (set) {
      const pair = set.split(';')[0]!;
      this.cookie = pair.endsWith('=') ? '' : pair;
    }
    return res;
  }

  /** The console login: no password (the front end sends an empty JSON object). */
  async login(body: unknown = {}): Promise<Response> {
    const res = await this.send('POST', '/api/console/login', body);
    if (res.ok) this.csrf = ((await res.clone().json()) as { csrf: string }).csrf;
    return res;
  }
}
