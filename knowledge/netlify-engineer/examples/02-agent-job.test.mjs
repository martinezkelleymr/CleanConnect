import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeStart, makeWorker, makeStatus } from './02-agent-job.mjs';

// In-memory stand-in for getStore({ name: 'console-jobs', consistency: 'strong' }).
const memoryStore = () => { const m = new Map(); return {
  setJSON: async (k, v) => void m.set(k, JSON.stringify(v)),
  get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null) }; };

test('start queues a job, background runs it, status reports progress', async () => {
  const store = memoryStore();
  let worker;
  const fetchImpl = async (url, init) => { assert.match(url, /-background$/); worker = init.body; return new Response(null, { status: 202 }); };
  const start = makeStart({ store, fetchImpl, siteUrl: 'https://cc.example' });
  assert.equal(start.config.rateLimit.windowSize, 60);
  const res = await start(new Request('https://cc.example/api/console/jobs', { method: 'POST', body: JSON.stringify({ agent: 'qa-engineer', task: 'write tests' }) }));
  assert.equal(res.status, 202);
  const { jobId } = await res.json();

  let n = 0;
  await makeWorker({ store, runStep: async () => ({ done: ++n === 3, note: `step ${n}` }) })(new Request('http://x', { method: 'POST', body: worker }));
  const status = await (await makeStatus({ store })(new Request('http://x'), { params: { id: jobId } })).json();
  assert.deepEqual(status, { status: 'done', steps: 3, lastNote: 'step 3' });
});

test('worker pauses before the 15-minute limit and status flags stalls', async () => {
  const store = memoryStore();
  await store.setJSON('jobs/j1', { status: 'queued', steps: 0, updatedAt: 0 });
  let clock = 0;
  await makeWorker({ store, budgetMs: 100, now: () => clock, runStep: async () => { clock += 60; return { done: false, note: 'x' }; } })(
    new Request('http://x', { method: 'POST', body: '{"jobId":"j1"}' }));
  assert.equal((await store.get('jobs/j1')).status, 'paused');
  await store.setJSON('jobs/j2', { status: 'running', steps: 1, updatedAt: 0 });
  const s = await (await makeStatus({ store, now: () => 10 * 60_000 })(new Request('http://x'), { params: { id: 'j2' } })).json();
  assert.equal(s.status, 'stalled');
});
