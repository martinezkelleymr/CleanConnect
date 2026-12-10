// Local mock of the Anthropic Messages API with streaming (Server-Sent Events), for tests only.
// No real Claude call in CI. The Agent Console builds `new Anthropic({ baseURL })` from ANTHROPIC_BASE_URL in tests
// (Linus reads it in test mode only), so a test does:
//   const claude = await start(0);
//   process.env.ANTHROPIC_BASE_URL = claude.url;      // the SDK appends /v1/messages
//   claude.enqueue(proposeChange({ summary: 'x', files: [{ path: 'src/a.ts', content: '...' }] }));
// Each POST /v1/messages takes the next queued scenario (or the default one when the queue is empty) and is recorded.
//
// Scenarios (builders below): text(), proposeChange(), refusal(), maxTokensToolUse(), budget400(), tierCap429(),
// rateLimit429(), overloaded529(), midStreamError(). Event order and field names follow the streaming docs:
// message_start, content_block_start, ping, content_block_delta (text_delta, input_json_delta), content_block_stop,
// message_delta (stop_reason, usage), message_stop; errors are `event: error`.
//
// Recording: { n, path, stream, model, toolNames, toolChoice, maxTokens, hasApiKey, anthropicVersion, body }. The key value
// is never stored.

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export const MOCK_API_KEY = 'mock-anthropic-key-for-tests'; // not a real key shape

/** The mock accepts the key in either `x-api-key` or `Authorization: Bearer <key>` (SDK 1.19 sends Bearer). Presence check only; the value is never stored or echoed. */
export function hasCredential(headers: IncomingMessage['headers']): boolean {
  const apiKey = headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.trim() !== '') return true;
  const auth = headers.authorization;
  return typeof auth === 'string' && /^Bearer\s+\S+/i.test(auth);
}

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'stop_sequence' | 'pause_turn';

export interface ToolUseSpec { name: string; input: unknown; id?: string; /** Split the JSON into this many deltas (default 3). */ chunks?: number }

export interface StreamScenario {
  kind: 'stream';
  /** Text blocks sent before any tool_use block. */
  text?: string;
  /** Thinking text, sent first as a thinking block (optional). */
  thinking?: string;
  toolUses?: ToolUseSpec[];
  stopReason: StopReason;
  model?: string;
  usage?: { input_tokens: number; output_tokens: number };
  /** Delay between events in ms (default 0) to let a test observe a partial stream. */
  delayMs?: number;
  /** After this many SSE events, send an `error` event (e.g. overloaded) and end. */
  errorAfterEvents?: number;
  errorType?: string;
  errorMessage?: string;
  /** Stop sending without a message_stop after this many events and destroy the socket (a dropped connection). */
  dropAfterEvents?: number;
  /** Cut each tool_use JSON short so it never parses (what max_tokens does mid tool call). */
  truncateToolJson?: boolean;
}
export interface ErrorScenario {
  kind: 'error';
  status: number;
  type: string;
  message: string;
  /** For the tier-cap 429: error.details.error_code. */
  errorCode?: string;
  headers?: Record<string, string>;
}
export type Scenario = StreamScenario | ErrorScenario;

export interface AnthropicCall {
  n: number;
  path: string;
  stream: boolean;
  model: string | null;
  toolNames: string[];
  toolChoice: unknown;
  maxTokens: number | null;
  hasApiKey: boolean;
  anthropicVersion: string | null;
  betas: string | null;
  body: Record<string, unknown> | null;
}

export interface AnthropicMock {
  url: string;
  port: number;
  calls: AnthropicCall[];
  enqueue(...scenarios: Scenario[]): void;
  /** Used when the queue is empty. Default: a short text answer. */
  setDefault(s: Scenario): void;
  reset(): void;
  close(): Promise<void>;
}

// ---------- scenario builders ----------

export const text = (t: string, over: Partial<StreamScenario> = {}): StreamScenario => ({ kind: 'stream', text: t, stopReason: 'end_turn', ...over });

/** The console's propose_change tool call: stop_reason tool_use, input streamed as input_json_delta. */
export const proposeChange = (
  input: { summary: string; files: Array<{ path: string; content?: string; delete?: boolean }> } | Record<string, unknown>,
  over: Partial<StreamScenario> = {},
): StreamScenario => ({
  kind: 'stream',
  text: 'I prepared a change for your review.',
  toolUses: [{ name: 'propose_change', input }],
  stopReason: 'tool_use',
  ...over,
});

export const refusal = (message = 'I cannot help with that request.'): StreamScenario => ({ kind: 'stream', text: message, stopReason: 'refusal' });

/** A tool_use cut off by max_tokens: the JSON is incomplete and the server must not run the tool. */
export const maxTokensToolUse = (name = 'propose_change'): StreamScenario => ({
  kind: 'stream', text: 'Working on it.', toolUses: [{ name, input: { summary: 'cut off', files: [{ path: 'src/a.ts', content: 'x' }] }, chunks: 4 }],
  stopReason: 'max_tokens', truncateToolJson: true,
});

/** Spend limit we set (docs/04 section 3.4): HTTP 400 invalid_request_error, no error code. */
export const budget400 = (): ErrorScenario => ({
  kind: 'error', status: 400, type: 'invalid_request_error',
  message: 'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.',
});
/** Tier cap: HTTP 429 rate_limit_error with details.error_code enforced_spend_limit_reached, and no retry-after. */
export const tierCap429 = (): ErrorScenario => ({
  kind: 'error', status: 429, type: 'rate_limit_error', message: 'Spend limit reached.', errorCode: 'enforced_spend_limit_reached',
});
/** An ordinary 429 with retry-after, NOT a budget error. */
export const rateLimit429 = (retryAfter = 2): ErrorScenario => ({
  kind: 'error', status: 429, type: 'rate_limit_error', message: 'Rate limit exceeded.', headers: { 'retry-after': String(retryAfter) },
});
export const overloaded529 = (): ErrorScenario => ({ kind: 'error', status: 529, type: 'overloaded_error', message: 'Overloaded' });
export const badRequest400 = (message = 'tool_choice: forced tool use is not supported'): ErrorScenario => ({ kind: 'error', status: 400, type: 'invalid_request_error', message });
export const unauthorized401 = (): ErrorScenario => ({ kind: 'error', status: 401, type: 'authentication_error', message: 'invalid x-api-key' });
export const midStreamError = (afterEvents = 4): StreamScenario => ({ kind: 'stream', text: 'Partial answer that never finishes', stopReason: 'end_turn', errorAfterEvents: afterEvents, errorType: 'overloaded_error', errorMessage: 'Overloaded' });

// ---------- SSE building (pure, exported for tests) ----------

export interface SseEvent { event: string; data: Record<string, unknown> }

const msgId = (n: number) => `msg_mock_${String(n).padStart(4, '0')}`;
const toolId = (n: number, i: number) => `toolu_mock_${n}_${i}`;

function splitJson(json: string, chunks: number): string[] {
  const n = Math.max(1, Math.min(chunks, json.length));
  const size = Math.ceil(json.length / n);
  const out: string[] = [];
  for (let i = 0; i < json.length; i += size) out.push(json.slice(i, i + size));
  return out;
}

export function buildEvents(s: StreamScenario, n = 1, requestModel?: string | null): SseEvent[] {
  const model = s.model ?? requestModel ?? 'claude-opus-5-5';
  const usage = s.usage ?? { input_tokens: 25, output_tokens: 40 };
  const ev: SseEvent[] = [];
  ev.push({ event: 'message_start', data: { type: 'message_start', message: { id: msgId(n), type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.input_tokens, output_tokens: 1 } } } });
  let index = 0;
  if (s.thinking) {
    ev.push({ event: 'content_block_start', data: { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } } });
    ev.push({ event: 'content_block_delta', data: { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: s.thinking } } });
    ev.push({ event: 'content_block_delta', data: { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'mock-signature' } } });
    ev.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index } });
    index += 1;
  }
  ev.push({ event: 'ping', data: { type: 'ping' } });
  if (s.text) {
    ev.push({ event: 'content_block_start', data: { type: 'content_block_start', index, content_block: { type: 'text', text: '' } } });
    const words = s.text.match(/\S+\s*/g) ?? [s.text];
    for (const w of words) ev.push({ event: 'content_block_delta', data: { type: 'content_block_delta', index, delta: { type: 'text_delta', text: w } } });
    ev.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index } });
    index += 1;
  }
  (s.toolUses ?? []).forEach((t, i) => {
    ev.push({ event: 'content_block_start', data: { type: 'content_block_start', index, content_block: { type: 'tool_use', id: t.id ?? toolId(n, i), name: t.name, input: {} } } });
    let json = JSON.stringify(t.input);
    if (s.truncateToolJson) json = json.slice(0, Math.max(1, Math.floor(json.length * 0.6)));
    for (const part of splitJson(json, t.chunks ?? 3)) ev.push({ event: 'content_block_delta', data: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: part } } });
    ev.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index } });
    index += 1;
  });
  ev.push({ event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: s.stopReason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } } });
  ev.push({ event: 'message_stop', data: { type: 'message_stop' } });
  return ev;
}

export const serialize = (e: SseEvent) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`;

/** Parse an SSE text body back into events (used by the tests and by any consumer that wants to assert on the stream). */
export function parseSse(body: string): SseEvent[] {
  return body.split('\n\n').filter((b) => b.trim()).map((block) => {
    const lines = block.split('\n');
    const event = (lines.find((l) => l.startsWith('event: ')) ?? '').slice(7);
    const data = lines.filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
    return { event, data: JSON.parse(data) };
  });
}

/** Build the non-streaming JSON message for the same scenario. */
export function buildMessage(s: StreamScenario, n = 1, requestModel?: string | null): Record<string, unknown> {
  const content: unknown[] = [];
  if (s.thinking) content.push({ type: 'thinking', thinking: s.thinking, signature: 'mock-signature' });
  if (s.text) content.push({ type: 'text', text: s.text });
  (s.toolUses ?? []).forEach((t, i) => content.push({ type: 'tool_use', id: t.id ?? toolId(n, i), name: t.name, input: t.input }));
  const usage = s.usage ?? { input_tokens: 25, output_tokens: 40 };
  return { id: msgId(n), type: 'message', role: 'assistant', model: s.model ?? requestModel ?? 'claude-opus-5-5', content, stop_reason: s.stopReason, stop_sequence: null, usage };
}

export function errorBody(e: ErrorScenario): Record<string, unknown> {
  const error: Record<string, unknown> = { type: e.type, message: e.message };
  if (e.errorCode) error.details = { error_code: e.errorCode };
  return { type: 'error', error, request_id: 'req_mock' };
}

// ---------- server ----------

export async function start(port = 0): Promise<AnthropicMock> {
  let calls: AnthropicCall[] = [];
  let queue: Scenario[] = [];
  let fallback: Scenario = text('Mock answer.');
  const sockets = new Set<import('node:net').Socket>();

  const readBody = (req: IncomingMessage): Promise<string> => new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://mock');
    const raw = req.method === 'POST' ? await readBody(req) : '';
    let body: Record<string, unknown> | null = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }

    if (req.method !== 'POST' || url.pathname !== '/v1/messages') {
      res.writeHead(404, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Not Found' } }));
    }
    const tools = Array.isArray(body?.tools) ? (body?.tools as Array<{ name?: string }>).map((t) => String(t?.name ?? '')) : [];
    const n = calls.length + 1;
    calls.push({
      n, path: url.pathname, stream: body?.stream === true, model: typeof body?.model === 'string' ? body.model : null,
      toolNames: tools, toolChoice: body?.tool_choice ?? null, maxTokens: typeof body?.max_tokens === 'number' ? body.max_tokens : null,
      hasApiKey: hasCredential(req.headers), anthropicVersion: (req.headers['anthropic-version'] as string) ?? null,
      betas: (req.headers['anthropic-beta'] as string) ?? null, body,
    });

    if (!hasCredential(req.headers)) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify(errorBody(unauthorized401())));
    }
    const sc = queue.length ? (queue.shift() as Scenario) : fallback;
    if (sc.kind === 'error') {
      res.writeHead(sc.status, { 'content-type': 'application/json', 'request-id': 'req_mock', ...(sc.headers ?? {}) });
      return void res.end(JSON.stringify(errorBody(sc)));
    }
    const model = typeof body?.model === 'string' ? body.model : null;
    if (body?.stream !== true) {
      res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_mock' });
      return void res.end(JSON.stringify(buildMessage(sc, n, model)));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'request-id': 'req_mock' });
    const events = buildEvents(sc, n, model);
    let sent = 0;
    for (const e of events) {
      if (sc.dropAfterEvents !== undefined && sent >= sc.dropAfterEvents) return void res.destroy();
      if (sc.errorAfterEvents !== undefined && sent >= sc.errorAfterEvents) {
        res.write(serialize({ event: 'error', data: { type: 'error', error: { type: sc.errorType ?? 'overloaded_error', message: sc.errorMessage ?? 'Overloaded' } } }));
        return void res.end();
      }
      res.write(serialize(e));
      sent += 1;
      if (sc.delayMs) await sleep(sc.delayMs);
    }
    res.end();
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: String(e) } }));
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve()); });
  const actual = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${actual}`,
    port: actual,
    get calls() { return calls; },
    enqueue: (...s) => { queue.push(...s); },
    setDefault: (s) => { fallback = s; },
    reset: () => { calls = []; queue = []; fallback = text('Mock answer.'); },
    close: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  } as AnthropicMock;
}

export { start as startAnthropicMock };
