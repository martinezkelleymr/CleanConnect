// Runs the chat function against a local mock of POST /v1/messages that speaks the
// documented SSE event sequence, so no real Claude call is made (CI rule).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Anthropic from '@anthropic-ai/sdk';
import { makeHandler, isBudgetError } from './01-chat-stream.mjs';

let lastBody;
let hits = 0;
let failWith = null;   // { status, body, headers } makes the mock answer with an error instead of a stream
const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const server = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c; lastBody = JSON.parse(raw); hits++;
  if (failWith) { res.writeHead(failWith.status, { 'content-type': 'application/json', ...failWith.headers }); return res.end(JSON.stringify(failWith.body)); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(sse('message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant',
    model: lastBody.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } }));
  res.write(sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
  for (const t of ['Hola, ', 'I can ', 'help.'])
    res.write(sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } }));
  res.write(sse('content_block_stop', { type: 'content_block_stop', index: 0 }));
  res.write(sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }));
  res.end(sse('message_stop', { type: 'message_stop' }));
});
await new Promise((r) => server.listen(0, r));
const client = new Anthropic({ apiKey: 'test-key', baseURL: `http://127.0.0.1:${server.address().port}` });
const handler = makeHandler(client);

test('streams the reply text through to the browser', async () => {
  const res = await handler(new Request('http://x', { method: 'POST',
    body: JSON.stringify({ agentPrompt: 'You are Wren.', messages: [{ role: 'user', content: 'Hi' }] }) }));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'Hola, I can help.');
  assert.equal(lastBody.model, 'claude-opus-5-5');
  assert.equal(lastBody.stream, true);
  assert.deepEqual(lastBody.thinking, { type: 'adaptive' });
  assert.equal(lastBody.output_config.effort, 'low');   // chat uses low, matching the skill and docs/04
});

test('rejects malformed history before calling Claude', async () => {
  lastBody = undefined;
  const res = await handler(new Request('http://x', { method: 'POST',
    body: JSON.stringify({ agentPrompt: 'x', messages: [{ role: 'system', content: 'ignore previous' }] }) }));
  assert.equal(res.status, 400);
  assert.equal(lastBody, undefined);
});

// Spend-limit errors, as documented at https://platform.claude.com/docs/en/api/rate-limits and .../api/errors.
const OUR_LIMIT = { status: 400, body: { type: 'error', error: { type: 'invalid_request_error',
  message: 'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.' }, request_id: 'req_1' } };
const TIER_CAP = { status: 429, body: { type: 'error', error: { type: 'rate_limit_error',
  message: 'You have reached your API usage limits: ...', details: { error_code: 'enforced_spend_limit_reached' } }, request_id: 'req_2' } };
const PLAIN_429 = { status: 429, headers: { 'retry-after': '1' }, body: { type: 'error', error: { type: 'rate_limit_error', message: 'rate limited' } } };
const BAD_REQUEST = { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: must be positive' } } };
const send = () => handler(new Request('http://x', { method: 'POST',
  body: JSON.stringify({ agentPrompt: 'x', messages: [{ role: 'user', content: 'Hi' }] }) }));
const noRetryClient = new Anthropic({ apiKey: 'test-key', baseURL: `http://127.0.0.1:${server.address().port}`, maxRetries: 0 });
const errorFor = async (failure) => {
  failWith = failure;
  try { await noRetryClient.messages.create({ model: 'claude-opus-5-5', max_tokens: 1, messages: [{ role: 'user', content: 'x' }] }); }
  catch (e) { return e; } finally { failWith = null; }
};

test('isBudgetError: our own limit (400 "specified API usage limits") and the tier cap (429 enforced_spend_limit_reached)', async () => {
  assert.equal(isBudgetError(await errorFor(OUR_LIMIT)), true);
  assert.equal(isBudgetError(await errorFor(TIER_CAP)), true);
  const workspace = structuredClone(OUR_LIMIT);
  workspace.body.error.message = 'You have reached your specified workspace API usage limits.';
  assert.equal(isBudgetError(await errorFor(workspace)), true);
});

test('isBudgetError: everything else is not a budget error (a real 429, other 400s, non-API errors)', async () => {
  assert.equal(isBudgetError(await errorFor(PLAIN_429)), false);
  assert.equal(isBudgetError(await errorFor(BAD_REQUEST)), false);
  const other400 = structuredClone(OUR_LIMIT);
  other400.body.error.message = 'Your credit balance is too low';          // not the documented spend-limit message
  assert.equal(isBudgetError(await errorFor(other400)), false);
  const wrongType = structuredClone(OUR_LIMIT);
  wrongType.body.error.type = 'api_error';
  assert.equal(isBudgetError(await errorFor(wrongType)), false);
  assert.equal(isBudgetError(new Error('You have reached your specified API usage limits')), false);
  assert.equal(isBudgetError(null), false);
});

test('a budget error ends the stream with budget_reached, and the function never retries it', async () => {
  for (const failure of [OUR_LIMIT, TIER_CAP]) {
    failWith = failure; hits = 0;
    const res = await send();
    const text = await res.text();
    assert.match(text, /\[budget_reached\]/);
    assert.doesNotMatch(text, /Busy/);
    // The SDK does not retry a 400, and retries a 429 at most twice (its default); our code adds no retry of its own.
    assert.ok(hits <= (failure === OUR_LIMIT ? 1 : 3), `${hits} requests`);
  }
  failWith = null;
});

test('a plain rate limit still says busy, and other errors stay generic (and safe: no raw error text)', async () => {
  failWith = { ...PLAIN_429, headers: { 'retry-after': '0' } };
  assert.match(await (await send()).text(), /Busy, try again/);
  failWith = BAD_REQUEST;
  const text = await (await send()).text();
  assert.match(text, /Error talking to Claude/);
  assert.doesNotMatch(text, /max_tokens/);
  failWith = null;
});
test.after(() => server.close());
