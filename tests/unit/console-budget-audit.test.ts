// @vitest-environment node
// Anthropic spend guards (docs/04 section 3.4, O4 lead decision 2026-12-10: 150 cents + 1,000,000 tokens a day),
// Blobs CAS helpers (row K5) and the audit log (row K8).
import { describe, it, expect, vi } from 'vitest';
import {
  BLOCK_KEY, blockUntilNextMonth, budgetStatus, checkBudget, readBudgetConfig, recordUsage,
} from '../../netlify/functions/_lib/console/budget';
import { createAuditLog, hashIp, pruneAudit, readAuditMonth, toEntry } from '../../netlify/functions/_lib/console/audit';
import {
  ConsoleError, createMemoryStore, nextNyMidnight, nextUtcMonthStart, nyDayKey, updateJSON, writeIf, type BlobStore,
} from '../../netlify/functions/_lib/console/common';

const cfg = readBudgetConfig({});
const T = Date.UTC(2026, 11, 10, 18, 0, 0); // 13:00 in New York

async function expectCode(p: Promise<unknown>, status: number, code: string) {
  try { await p; } catch (e) {
    expect(e).toBeInstanceOf(ConsoleError);
    expect((e as ConsoleError).status).toBe(status);
    expect((e as ConsoleError).code).toBe(code);
    return e as ConsoleError;
  }
  throw new Error(`expected ${status} ${code}`);
}

describe('budget config', () => {
  it('defaults to 150 cents and 1,000,000 tokens; bad values fall back to the defaults', () => {
    expect(cfg).toEqual({ dailyBudgetCents: 150, dailyTokenBackstop: 1_000_000 });
    expect(readBudgetConfig({ CONSOLE_DAILY_BUDGET_CENTS: '75', CONSOLE_DAILY_TOKEN_BACKSTOP: '250000' }))
      .toEqual({ dailyBudgetCents: 75, dailyTokenBackstop: 250_000 });
    for (const v of ['0', '-5', '1.5', 'abc', '', '1e9']) {
      expect(readBudgetConfig({ CONSOLE_DAILY_BUDGET_CENTS: v }).dailyBudgetCents, v).toBe(150);
    }
  });
});

describe('time helpers', () => {
  it('uses the New York day and the next NY midnight, across DST', () => {
    expect(nyDayKey(Date.UTC(2026, 11, 11, 4, 59))).toBe('2026-12-10'); // 23:59 EST
    expect(nyDayKey(Date.UTC(2026, 11, 11, 5, 0))).toBe('2026-12-11');
    expect(nextNyMidnight(T)).toBe(Date.UTC(2026, 11, 11, 5, 0));
    expect(nextNyMidnight(Date.UTC(2026, 2, 8, 6, 30))).toBe(Date.UTC(2026, 2, 9, 4, 0)); // the day DST starts
    expect(nextNyMidnight(Date.UTC(2026, 10, 1, 4, 30))).toBe(Date.UTC(2026, 10, 2, 5, 0)); // the day DST ends
    expect(nextUtcMonthStart(T)).toBe(Date.UTC(2027, 0, 1));
  });
});

describe('daily budget', () => {
  it('passes under the limit and refuses at 150 cents of estimated spend, with Retry-After to NY midnight', async () => {
    const store = createMemoryStore();
    await checkBudget(store, cfg, T);
    // Opus 5.5: 74,000 output tokens = $1.48 → still under
    await recordUsage(store, { output_tokens: 74_000 }, 'claude-opus-5-5', 'claude-opus-5-5', T);
    await checkBudget(store, cfg, T);
    await recordUsage(store, { output_tokens: 1_000 }, 'claude-opus-5-5', null, T); // now $1.50
    const e = await expectCode(checkBudget(store, cfg, T), 429, 'token_budget_exhausted');
    expect(e.retryAfterSeconds).toBe(11 * 3600); // 13:00 → midnight in New York
    await checkBudget(store, cfg, nextNyMidnight(T)); // a new day
  });

  it('the token backstop also binds (cheap model, many tokens)', async () => {
    const store = createMemoryStore();
    await recordUsage(store, { input_tokens: 999_999 }, 'claude-haiku-5-5', null, T);
    await checkBudget(store, cfg, T);
    await recordUsage(store, { input_tokens: 1 }, 'claude-haiku-5-5', null, T);
    await expectCode(checkBudget(store, cfg, T), 429, 'token_budget_exhausted');
  });

  it('reports usage for the session action in whole cents (rounded up)', async () => {
    const store = createMemoryStore();
    await recordUsage(store, { input_tokens: 1000, output_tokens: 1000 }, 'claude-opus-5-5', null, T);
    const s = await budgetStatus(store, cfg, T);
    expect(s).toMatchObject({ tokens_today: 2000, spent_cents_today: 3, estimated_month_cents: 3, daily_budget_cents: 150, blocked_until: null });
  });
});

describe('monthly Anthropic limit flag', () => {
  it('sets the flag once, audits once, and blocks until 00:00 UTC on the 1st', async () => {
    const store = createMemoryStore();
    const audit = vi.fn(async () => {});
    const results = await Promise.all(Array.from({ length: 5 }, () => blockUntilNextMonth(store, audit, { userId: null }, T)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ event: 'budget_reached' }));
    const e = await expectCode(checkBudget(store, cfg, T), 429, 'budget_reached');
    expect(e.retryAfterSeconds).toBe((Date.UTC(2027, 0, 1) - T) / 1000);
    await checkBudget(store, cfg, Date.UTC(2027, 0, 1, 0, 0, 1)); // lifts at the month start
    expect((await budgetStatus(store, cfg, T)).blocked_until).toBe('2027-01-01T00:00:00.000Z');
  });

  it('a flag from last month is replaced (and audited) when the limit is hit again', async () => {
    const store = createMemoryStore();
    await store.setJSON(BLOCK_KEY, { until: '2026-12-01T00:00:00.000Z', set_at: 'x', code: 'budget_reached' });
    const audit = vi.fn(async () => {});
    expect(await blockUntilNextMonth(store, audit, {}, T)).toBe(true);
    expect(audit).toHaveBeenCalledTimes(1);
  });
});

describe('CAS helpers (row K5)', () => {
  it('parallel increments never lose an update', async () => {
    const store = createMemoryStore();
    await Promise.all(Array.from({ length: 8 }, () => updateJSON<{ n: number }>(store, 'c', (c) => ({ n: (c?.n ?? 0) + 1 }), 20)));
    expect(await store.get('c', { type: 'json' })).toEqual({ n: 8 });
  });
  it('a store that keeps losing fails closed with 503, never "allowed"', async () => {
    const base = createMemoryStore();
    const losing: BlobStore = { ...base, setJSON: async () => ({ modified: false }) };
    await expectCode(updateJSON(losing, 'c', () => ({ n: 1 })), 503, 'retry_later');
  });
  it('a store without conditional-write results fails closed', async () => {
    const base = createMemoryStore();
    const old: BlobStore = { ...base, setJSON: async () => undefined };
    await expectCode(writeIf(old, 'k', 1, { onlyIfNew: true }), 500, 'internal');
  });
});

describe('audit log (row K8)', () => {
  it('stores allow-listed fields only, redacts token shapes and never stores free text', () => {
    const e = toEntry({
      event: 'approve', userId: '11111111-2222-4333-8444-555555555555', agent: 'agent-console-engineer',
      proposalId: 'abc-123', files: ['src/a.ts', 'sk-ant-' + 'x'.repeat(20)], commitSha: 'f'.repeat(40), code: 'committed',
      counts: { tokens: 10, bad_value: 1.5, ['x'.repeat(40)]: 1 },
      ...({ prompt: 'secret prompt', token: 'eyJabc' } as object),
    }, T);
    expect(e).toEqual({
      t: '2026-12-10T18:00:00.000Z', event: 'approve', user_id: '11111111-2222-4333-8444-555555555555',
      agent: 'agent-console-engineer', proposal_id: 'abc-123', files: ['src/a.ts', '[redacted]'], commit_sha: 'f'.repeat(40),
      code: 'committed', counts: { tokens: 10 },
    });
    expect(toEntry({ event: 'chat', userId: 'not a uuid', agent: '<script>', code: 'a b' }, T))
      .toEqual({ t: '2026-12-10T18:00:00.000Z', event: 'chat', user_id: '[invalid]', agent: '[invalid]', code: '[invalid]' });
  });

  it('appends one key per entry under the UTC month, readable and prunable after 12 months', async () => {
    const store = createMemoryStore();
    let now = Date.UTC(2025, 10, 15);
    const audit = createAuditLog(store, { now: () => now });
    await audit({ event: 'login_ok' });
    now = T;
    await audit({ event: 'login_fail', ipHash: hashIp('203.0.113.9', 'k'.repeat(32)) });
    await audit({ event: 'logout' });
    const dec = await readAuditMonth(store, '2026-12');
    expect(dec.map((x) => x.event)).toEqual(['login_fail', 'logout']);
    expect(dec[0]!.ip_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(dec)).not.toContain('203.0.113.9');
    expect(await pruneAudit(store, T)).toBe(1); // 2025-11 is older than the 12 kept months (2026-01..2026-12)
    expect((await store.list()).blobs).toHaveLength(2);
  });

  it('an audit write failure never breaks the action', async () => {
    const base = createMemoryStore();
    const broken: BlobStore = { ...base, setJSON: async () => { throw new Error('blobs down'); } };
    const onError = vi.fn();
    await createAuditLog(broken, { onError })({ event: 'chat' });
    expect(onError).toHaveBeenCalledOnce();
  });

  it('hashIp is keyed: the same IP under another key gives another hash; no key, no hash', () => {
    expect(hashIp('203.0.113.9', 'a'.repeat(32))).not.toBe(hashIp('203.0.113.9', 'b'.repeat(32)));
    expect(hashIp('203.0.113.9', '')).toBeNull();
    expect(hashIp(null, 'a'.repeat(32))).toBeNull();
  });
});
