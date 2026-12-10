// Claude Code model aliases → Claude API model IDs (docs/04-agent-console.md section 2), and the price table used
// to estimate spend in integer units (docs/04 section 3.4, docs/06 section 12).
//
// Sources: knowledge/agent-console-engineer/docs/claude-messages-api.md (model table, Dec 2026) and the
// claude-api-integration skill. Exact IDs, no date suffix. Keep MODEL_ALIASES in sync with
// scripts/build-agents-json.mjs (a unit test checks it).

export const MODEL_IDS = {
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
  fable: 'claude-fable-5-2',
} as const;

export type ModelId = (typeof MODEL_IDS)[keyof typeof MODEL_IDS];

/** The only model IDs the console will send to the API. A full ID in an agent file must be on this list. */
export const ALLOWED_MODEL_IDS: readonly ModelId[] = Object.values(MODEL_IDS);

/**
 * Frontmatter `model` → API ID. `opus`, `inherit` and a missing value are Opus 5.5 (docs/04 table). `fable` is a
 * Claude Code alias (agent-design skill); it is used only when an agent file asks for it. Anything else throws, so a
 * typo fails the build (scripts/build-agents-json.mjs) instead of silently picking a model.
 */
export const MODEL_ALIASES: Readonly<Record<string, ModelId>> = {
  opus: MODEL_IDS.opus,
  inherit: MODEL_IDS.opus,
  sonnet: MODEL_IDS.sonnet,
  haiku: MODEL_IDS.haiku,
  fable: MODEL_IDS.fable,
};

export function resolveModelId(model: unknown): ModelId {
  if (model === undefined || model === null || model === '') return MODEL_IDS.opus;
  if (typeof model !== 'string') throw new Error('model must be a string');
  const key = model.trim();
  if (Object.hasOwn(MODEL_ALIASES, key)) return MODEL_ALIASES[key] as ModelId;
  if ((ALLOWED_MODEL_IDS as readonly string[]).includes(key)) return key as ModelId;
  throw new Error(`unknown or not allow-listed model: ${key.slice(0, 60)}`);
}

// ---------------------------------------------------------------- prices

/**
 * Prices in **nano-cents per token** (1 cent = 1e9 nano-cents), so every rate is an integer:
 * $1 per million tokens = 100 cents / 1e6 tokens = 100,000 nano-cents per token.
 * Base rates from the knowledge note (Dec 2026). Cache reads are 0.1x input, 5-minute cache writes 1.25x input.
 * The Anthropic Console stays the source of truth; this table only estimates.
 */
export interface ModelPrice {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

const perMTok = (dollars: number) => Math.round(dollars * 100_000);
const price = (inDollars: number, outDollars: number): ModelPrice => ({
  input: perMTok(inDollars),
  output: perMTok(outDollars),
  cacheWrite: Math.round(perMTok(inDollars) * 1.25),
  cacheRead: Math.round(perMTok(inDollars) * 0.1),
});

export const PRICES: Readonly<Record<ModelId, ModelPrice>> = {
  'claude-opus-5-5': price(4, 20),
  'claude-sonnet-5-5': price(2, 10),
  'claude-haiku-5-5': price(0.1, 0.5),
  'claude-fable-5-2': price(8, 40),
};

export interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0);

export function totalTokens(usage: Usage | null | undefined): number {
  if (!usage) return 0;
  return count(usage.input_tokens) + count(usage.output_tokens)
    + count(usage.cache_creation_input_tokens) + count(usage.cache_read_input_tokens);
}

/**
 * Estimated cost of one response in nano-cents (integer). Uses the model that served the response when it is a
 * known ID (a server-side fallback may answer with another model), else the requested one, and never the cheaper of
 * the two: a fallback should not make the estimate smaller.
 */
export function estimateNanoCents(usage: Usage | null | undefined, requested: ModelId, served?: string | null): number {
  if (!usage) return 0;
  const candidates = [PRICES[requested]];
  if (served && Object.hasOwn(PRICES, served)) candidates.push(PRICES[served as ModelId]);
  const p = candidates.reduce((a, b) => (b.output > a.output ? b : a));
  return count(usage.input_tokens) * p.input
    + count(usage.output_tokens) * p.output
    + count(usage.cache_creation_input_tokens) * p.cacheWrite
    + count(usage.cache_read_input_tokens) * p.cacheRead;
}

export const NANO_PER_CENT = 1_000_000_000;
/** Nano-cents → whole cents, rounded up (an estimate should not under-count). */
export const nanoToCents = (nano: number) => Math.ceil(nano / NANO_PER_CENT);
