// Anthropic spend guards in the `budgets` Blobs store (docs/04 section 3.4, docs/06 section 12, O4).
//
// Lead decision on O4 (2026-12-10, relayed by the orchestrator): daily limit 150 cents of ESTIMATED spend
// (America/New_York day) with a 1,000,000-token backstop. Both are configurable:
//   CONSOLE_DAILY_BUDGET_CENTS     default 150
//   CONSOLE_DAILY_TOKEN_BACKSTOP   default 1000000
// The $50 monthly hard limit (D10.4) is enforced by Anthropic. When a call hits it, the caller sets
// `anthropic_blocked_until` (00:00 UTC on the 1st of next month) with blockUntilNextMonth(): one audit entry, and from
// then on checkBudget() refuses chat and job starts with 429 budget_reached BEFORE any Claude call.
// Approve, Reject and Revert never call this module: they keep working at the limit.
//
// Spend is kept in integer nano-cents (models.ts) and reported in whole cents, rounded up.

import { randomUUID } from 'node:crypto';
import type { BlobStore } from './common';
import { ConsoleError, STRONG, nextNyMidnight, nextUtcMonthStart, nyDayKey, secondsUntil, updateJSON, utcMonthKey, writeIf } from './common';
import type { AuditWriter } from './audit';
import type { ModelId, Usage } from './models';
import { NANO_PER_CENT, PRICES, estimateNanoCents, nanoToCents, totalTokens } from './models';

export const DEFAULT_DAILY_BUDGET_CENTS = 150;
export const DEFAULT_DAILY_TOKEN_BACKSTOP = 1_000_000;
export const BLOCK_KEY = 'anthropic_blocked_until';

export interface BudgetConfig {
  dailyBudgetCents: number;
  dailyTokenBackstop: number;
}

/** A missing or malformed value falls back to the default (the defaults are the restrictive lead decision). */
export function readBudgetConfig(env: Record<string, string | undefined>): BudgetConfig {
  const int = (raw: string | undefined, def: number) => {
    if (raw === undefined || !/^\d{1,12}$/.test(raw.trim())) return def;
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : def;
  };
  return {
    dailyBudgetCents: int(env.CONSOLE_DAILY_BUDGET_CENTS, DEFAULT_DAILY_BUDGET_CENTS),
    dailyTokenBackstop: int(env.CONSOLE_DAILY_TOKEN_BACKSTOP, DEFAULT_DAILY_TOKEN_BACKSTOP),
  };
}

interface Counter { tokens: number; nano_cents: number; calls: number }
interface BlockFlag { until: string; set_at: string; code: string }

const dayKey = (now: number) => `daily/${nyDayKey(now)}`;
const monthKey = (now: number) => `monthly/${utcMonthKey(now)}`;
const asCounter = (v: unknown): Counter => {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Counter>;
  const n = (x: unknown) => (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : 0);
  return { tokens: n(o.tokens), nano_cents: n(o.nano_cents), calls: n(o.calls) };
};

async function readBlock(store: BlobStore, now: number): Promise<number | null> {
  const flag = (await store.get(BLOCK_KEY, STRONG)) as Partial<BlockFlag> | null;
  if (!flag || typeof flag.until !== 'string') return null;
  const until = Date.parse(flag.until);
  return Number.isFinite(until) && until > now ? until : null;
}

// ---------------------------------------------------------------- worst case (Argus budget ruling 3)

/** The most expensive input and output rates in the price table, whatever model the call asks for. */
const MAX_PRICE = Object.values(PRICES).reduce((a, p) => ({ input: Math.max(a.input, p.input), output: Math.max(a.output, p.output) }), { input: 0, output: 0 });

/** A conservative input-token estimate for a request: about 3 characters per token over the whole JSON body. */
export function estimateInputTokens(params: unknown): number {
  let n = 0;
  try { n = JSON.stringify(params)?.length ?? 0; } catch { n = 0; }
  return Math.ceil(n / 3);
}

export interface WorstCase { tokens: number; nanoCents: number }

/** max_tokens at the top output price plus the estimated input at the top input price. */
export function worstCase(maxTokens: number, estimatedInputTokens: number): WorstCase {
  const out = Math.max(0, Math.floor(maxTokens));
  const inp = Math.max(0, Math.floor(estimatedInputTokens));
  return { tokens: out + inp, nanoCents: out * MAX_PRICE.output + inp * MAX_PRICE.input };
}

/** CL-4 fallback entries for today (usage/<day>/<uuid>), written when the counter update failed. */
const fallbackPrefix = (now: number) => `usage/${nyDayKey(now)}/`;

async function fallbackTotals(store: BlobStore, now: number): Promise<Counter> {
  const total: Counter = { tokens: 0, nano_cents: 0, calls: 0 };
  const { blobs } = await store.list({ prefix: fallbackPrefix(now) });
  for (const b of blobs.slice(0, 1000)) {
    const c = asCounter(await store.get(b.key, STRONG));
    total.tokens += c.tokens; total.nano_cents += c.nano_cents; total.calls += c.calls;
  }
  return total;
}

/**
 * Call before every Claude request (chat turn, job start, each job step). Throws ConsoleError 429 with Retry-After:
 * `budget_reached` while the monthly flag is set, `token_budget_exhausted` when today's estimated spend or tokens are
 * at the limit, or (Argus ruling 3) when today's spend plus this call's worst case would pass it. No reservation:
 * calls of one job run one at a time, and at most 2 jobs run at once (console.ts).
 */
export async function checkBudget(store: BlobStore, config: BudgetConfig, now = Date.now(), next?: WorstCase): Promise<void> {
  const until = await readBlock(store, now);
  if (until !== null) throw new ConsoleError(429, 'budget_reached', { retryAfterSeconds: secondsUntil(now, until) });
  const counted = asCounter(await store.get(dayKey(now), STRONG));
  const fallback = await fallbackTotals(store, now);
  const nano = counted.nano_cents + fallback.nano_cents + (next?.nanoCents ?? 0);
  const tokens = counted.tokens + fallback.tokens + (next?.tokens ?? 0);
  const limitNano = config.dailyBudgetCents * NANO_PER_CENT;
  const over = next ? nano > limitNano || tokens > config.dailyTokenBackstop : nano >= limitNano || tokens >= config.dailyTokenBackstop;
  if (over) throw new ConsoleError(429, 'token_budget_exhausted', { retryAfterSeconds: secondsUntil(now, nextNyMidnight(now)) });
}

/** Adds one response's usage to today's and this month's counters. Returns the estimated cost in nano-cents. */
export async function recordUsage(store: BlobStore, usage: Usage | null | undefined, requested: ModelId,
  served?: string | null, now = Date.now()): Promise<number> {
  const tokens = totalTokens(usage);
  const nano = estimateNanoCents(usage, requested, served);
  if (tokens === 0 && nano === 0) return 0;
  const add = (c: unknown): Counter => {
    const x = asCounter(c);
    return { tokens: x.tokens + tokens, nano_cents: x.nano_cents + nano, calls: x.calls + 1 };
  };
  await updateJSON<Counter>(store, dayKey(now), add);
  await updateJSON<Counter>(store, monthKey(now), add);
  return nano;
}

/**
 * CL-4: records usage on every outcome and never throws. If the counter update fails, the usage goes to an
 * append-only `usage/<day>/<uuid>` key (onlyIfNew) that checkBudget also sums, and an `alert` is audited.
 */
export async function recordUsageSafe(store: BlobStore, usage: Usage | null | undefined, requested: ModelId,
  served: string | null | undefined, now: number, audit: AuditWriter | null): Promise<void> {
  try {
    await recordUsage(store, usage, requested, served, now);
    return;
  } catch { /* fall through to the append-only key */ }
  const entry: Counter = { tokens: totalTokens(usage), nano_cents: estimateNanoCents(usage, requested, served), calls: 1 };
  let saved = false;
  try { saved = await writeIf(store, `${fallbackPrefix(now)}${randomUUID()}`, entry, { onlyIfNew: true }); } catch { saved = false; }
  try { await audit?.({ event: 'alert', code: saved ? 'usage_record_fallback' : 'usage_record_lost', counts: { tokens: entry.tokens } }); } catch { /* ignore */ }
}

/**
 * Sets the monthly block flag after Anthropic refused with a budget error (claude.ts isBudgetError). Idempotent: only
 * the call that actually sets a new flag writes the audit entry, so a burst of failing calls audits once.
 * Returns true if this call set the flag.
 */
export async function blockUntilNextMonth(store: BlobStore, audit: AuditWriter | null, ctx: { userId?: string | null } = {},
  now = Date.now()): Promise<boolean> {
  const until = nextUtcMonthStart(now);
  const flag: BlockFlag = { until: new Date(until).toISOString(), set_at: new Date(now).toISOString(), code: 'budget_reached' };
  for (let i = 0; i < 3; i++) {
    const entry = await store.getWithMetadata(BLOCK_KEY, STRONG);
    const current = entry?.data as Partial<BlockFlag> | null | undefined;
    if (current && typeof current.until === 'string' && Date.parse(current.until) > now) return false; // already blocked
    const won = entry?.etag
      ? await writeIf(store, BLOCK_KEY, flag, { onlyIfMatch: entry.etag })
      : await writeIf(store, BLOCK_KEY, flag, { onlyIfNew: true });
    if (won) {
      await audit?.({ event: 'budget_reached', userId: ctx.userId ?? null, code: 'anthropic_spend_limit' });
      return true;
    }
  }
  return false;
}

export interface BudgetStatus {
  tokens_today: number;
  spent_cents_today: number;
  daily_budget_cents: number;
  daily_token_backstop: number;
  /** Estimated, from usage x the price table. The Anthropic Console is the source of truth. */
  estimated_month_cents: number;
  blocked_until: string | null;
  daily_resets_at: string;
}

/** For the `session` action: what the console shows next to Send and Start job. */
export async function budgetStatus(store: BlobStore, config: BudgetConfig, now = Date.now()): Promise<BudgetStatus> {
  const today = asCounter(await store.get(dayKey(now), STRONG));
  const month = asCounter(await store.get(monthKey(now), STRONG));
  const until = await readBlock(store, now);
  return {
    tokens_today: today.tokens,
    spent_cents_today: nanoToCents(today.nano_cents),
    daily_budget_cents: config.dailyBudgetCents,
    daily_token_backstop: config.dailyTokenBackstop,
    estimated_month_cents: nanoToCents(month.nano_cents),
    blocked_until: until === null ? null : new Date(until).toISOString(),
    daily_resets_at: new Date(nextNyMidnight(now)).toISOString(),
  };
}
