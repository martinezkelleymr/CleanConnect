// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as A from '../mocks/anthropic-sse';

// Self-tests of the Messages API streaming mock (no real Claude call in CI).
let m: A.AnthropicMock;
beforeEach(async () => { m = await A.start(0); });
afterEach(async () => { await m.close(); });

const post = (body: Record<string, unknown>, key: string | null = A.MOCK_API_KEY) =>
  fetch(`${m.url}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) },
    body: JSON.stringify(body),
  });
const req = (over: Record<string, unknown> = {}) => ({ model: 'claude-opus-5-5', max_tokens: 1024, stream: true, messages: [{ role: 'user', content: 'hi' }], ...over });

/** Rebuild the final message from the SSE events the way the SDK does. */
function accumulate(events: A.SseEvent[]) {
  const blocks: Array<Record<string, unknown>> = [];
  const json: Record<number, string> = {};
  let stop: string | null = null;
  for (const e of events) {
    const d = e.data as Record<string, any>;
    if (e.event === 'content_block_start') blocks[d.index] = { ...d.content_block };
    if (e.event === 'content_block_delta') {
      if (d.delta.type === 'text_delta') blocks[d.index].text = String(blocks[d.index].text ?? '') + d.delta.text;
      if (d.delta.type === 'input_json_delta') json[d.index] = (json[d.index] ?? '') + d.delta.partial_json;
    }
    if (e.event === 'message_delta') stop = d.delta.stop_reason;
  }
  for (const [i, j] of Object.entries(json)) { try { blocks[Number(i)].input = JSON.parse(j); } catch { blocks[Number(i)].input = { __truncated: j }; } }
  return { blocks, stop };
}

describe('anthropic mock: streaming', () => {
  it('streams a text answer with the documented event order', async () => {
    m.enqueue(A.text('Hello from the mock agent.'));
    const r = await post(req());
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    const ev = A.parseSse(await r.text());
    const names = ev.map((e) => e.event);
    expect(names[0]).toBe('message_start');
    expect(names.at(-2)).toBe('message_delta');
    expect(names.at(-1)).toBe('message_stop');
    expect(names).toContain('ping');
    const { blocks, stop } = accumulate(ev);
    expect(blocks[0]).toMatchObject({ type: 'text', text: 'Hello from the mock agent.' });
    expect(stop).toBe('end_turn');
  });
  it('a propose_change tool_use arrives as input_json_delta chunks that join into valid JSON', async () => {
    const input = { summary: 'Fix the footer', files: [{ path: 'src/footer.ts', content: 'export const x = 1;\n' }] };
    m.enqueue(A.proposeChange(input));
    const ev = A.parseSse(await (await post(req({ tools: [{ name: 'propose_change', input_schema: { type: 'object' } }] }))).text());
    const deltas = ev.filter((e) => (e.data as any).delta?.type === 'input_json_delta');
    expect(deltas.length).toBeGreaterThan(1);
    const { blocks, stop } = accumulate(ev);
    const tool = blocks.find((b) => b.type === 'tool_use') as Record<string, unknown>;
    expect(tool.name).toBe('propose_change');
    expect(tool.id).toMatch(/^toolu_mock_/);
    expect(tool.input).toEqual(input);
    expect(stop).toBe('tool_use');
  });
  it('refusal and max_tokens stop reasons; a truncated tool call never parses', async () => {
    m.enqueue(A.refusal(), A.maxTokensToolUse());
    expect(accumulate(A.parseSse(await (await post(req())).text())).stop).toBe('refusal');
    const acc = accumulate(A.parseSse(await (await post(req())).text()));
    expect(acc.stop).toBe('max_tokens');
    expect((acc.blocks.find((b) => b.type === 'tool_use') as any).input).toHaveProperty('__truncated');
  });
  it('thinking blocks come first and keep indexes consecutive', async () => {
    m.enqueue({ ...A.text('answer'), thinking: 'reasoning' });
    const ev = A.parseSse(await (await post(req())).text());
    const starts = ev.filter((e) => e.event === 'content_block_start').map((e) => [(e.data as any).index, (e.data as any).content_block.type]);
    expect(starts).toEqual([[0, 'thinking'], [1, 'text']]);
  });
  it('a stream error event ends the stream without message_stop', async () => {
    m.enqueue(A.midStreamError(4));
    const ev = A.parseSse(await (await post(req())).text());
    expect(ev.at(-1)?.event).toBe('error');
    expect((ev.at(-1)?.data as any).error.type).toBe('overloaded_error');
    expect(ev.map((e) => e.event)).not.toContain('message_stop');
  });
  it('non-streaming requests get the same scenario as one JSON message', async () => {
    m.enqueue(A.proposeChange({ summary: 's', files: [] }));
    const j = await (await post(req({ stream: false }))).json() as any;
    expect(j).toMatchObject({ type: 'message', role: 'assistant', stop_reason: 'tool_use', model: 'claude-opus-5-5' });
    expect(j.content.map((c: any) => c.type)).toEqual(['text', 'tool_use']);
  });
  it('scenarios are used in order, then the default', async () => {
    m.enqueue(A.text('first'));
    m.setDefault(A.text('fallback'));
    const a = accumulate(A.parseSse(await (await post(req())).text())).blocks[0].text;
    const b = accumulate(A.parseSse(await (await post(req())).text())).blocks[0].text;
    expect([a, b]).toEqual(['first', 'fallback']);
  });
});

describe('anthropic mock: errors the console must classify', () => {
  it('budget 400: invalid_request_error whose message starts with the documented prefix, no error code', async () => {
    m.enqueue(A.budget400());
    const r = await post(req());
    expect(r.status).toBe(400);
    const j = await r.json() as any;
    expect(j.type).toBe('error');
    expect(j.error.type).toBe('invalid_request_error');
    expect(j.error.message.startsWith('You have reached your specified API usage limits')).toBe(true);
    expect(j.error.details).toBeUndefined();
  });
  it('tier cap 429 carries details.error_code and no retry-after; a plain 429 carries retry-after and no code', async () => {
    m.enqueue(A.tierCap429(), A.rateLimit429(7));
    const cap = await post(req());
    expect(cap.status).toBe(429);
    expect(cap.headers.get('retry-after')).toBeNull();
    expect(((await cap.json()) as any).error.details.error_code).toBe('enforced_spend_limit_reached');
    const plain = await post(req());
    expect(plain.status).toBe(429);
    expect(plain.headers.get('retry-after')).toBe('7');
    expect(((await plain.json()) as any).error.details).toBeUndefined();
  });
  it('529, 401 (no key), and a non-budget 400 (forced tool_choice)', async () => {
    m.enqueue(A.overloaded529(), A.badRequest400());
    expect((await post(req())).status).toBe(529);
    const bad = await post(req());
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error.message).not.toMatch(/^You have reached your specified API usage limits/);
    expect((await post(req(), null)).status).toBe(401);
  });
  it('unknown routes are 404', async () => {
    expect((await fetch(`${m.url}/v1/other`)).status).toBe(404);
  });
});

describe('anthropic mock: recording', () => {
  it('records model, tools, tool_choice, max_tokens and the version, never the key', async () => {
    await (await post(req({ tools: [{ name: 'list_files' }, { name: 'read_file' }, { name: 'propose_change' }], tool_choice: { type: 'auto' } }))).text();
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]).toMatchObject({ stream: true, model: 'claude-opus-5-5', toolNames: ['list_files', 'read_file', 'propose_change'], toolChoice: { type: 'auto' }, maxTokens: 1024, hasApiKey: true, anthropicVersion: '2023-06-01' });
    expect(JSON.stringify(m.calls)).not.toContain(A.MOCK_API_KEY);
  });
  it('accepts the key as x-api-key or as Authorization: Bearer, and rejects neither or an empty one', async () => {
    const send = (headers: Record<string, string>) =>
      fetch(`${m.url}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(req({ stream: false })) });
    expect((await send({ 'x-api-key': A.MOCK_API_KEY })).status).toBe(200);
    expect((await send({ authorization: `Bearer ${A.MOCK_API_KEY}` })).status).toBe(200);
    for (const h of <Array<Record<string, string>>>[{}, { 'x-api-key': '' }, { authorization: 'Bearer ' }, { authorization: 'Basic abc' }]) {
      const r = await send(h);
      expect(r.status).toBe(401);
      expect(await r.text()).not.toContain(A.MOCK_API_KEY);
    }
    expect(m.calls.map((c) => c.hasApiKey)).toEqual([true, true, false, false, false, false]);
    expect(JSON.stringify(m.calls)).not.toContain(A.MOCK_API_KEY);
  });
  it('reset clears calls and the queue', async () => {
    m.enqueue(A.refusal());
    await (await post(req())).text();
    m.reset();
    expect(m.calls).toEqual([]);
    expect(accumulate(A.parseSse(await (await post(req())).text())).stop).toBe('end_turn');
  });
});
