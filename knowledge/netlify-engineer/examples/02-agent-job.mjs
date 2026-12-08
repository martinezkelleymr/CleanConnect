// Example 2: long agent job within Free-plan limits.
// start (sync, 60 s, rate-limited) → job-background (15 min, 202) → status polled from Blobs (strong consistency).
// Sources: https://docs.netlify.com/build/functions/background-functions/
//          https://docs.netlify.com/build/data-and-storage/netlify-blobs/
import { randomUUID } from 'node:crypto';

// netlify/functions/console-start.mts
export function makeStart({ store, fetchImpl = fetch, siteUrl }) {
  const handler = async (req) => {
    const { agent, task } = await req.json();
    const jobId = randomUUID();
    await store.setJSON(`jobs/${jobId}`, { status: 'queued', agent, task, steps: 0, updatedAt: Date.now() });
    const res = await fetchImpl(`${siteUrl}/.netlify/functions/console-job-background`, {
      method: 'POST', body: JSON.stringify({ jobId }) });
    if (res.status !== 202) return Response.json({ error: 'could not start job' }, { status: 502 });
    return Response.json({ jobId }, { status: 202 });
  };
  handler.config = { path: '/api/console/jobs', method: 'POST',
    rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] } };
  return handler;
}

// netlify/functions/console-job-background.mts: runs up to 15 min, checkpoints each step.
export function makeWorker({ store, runStep, budgetMs = 14 * 60_000, now = Date.now }) {
  return async (req) => {
    const { jobId } = await req.json();
    const started = now();
    const job = await store.get(`jobs/${jobId}`, { type: 'json' });
    if (!job || job.status === 'done') return;
    let state = { ...job, status: 'running' };
    while (true) {
      if (now() - started > budgetMs) {          // stop before the hard 15-min limit; resumable
        await store.setJSON(`jobs/${jobId}`, { ...state, status: 'paused', updatedAt: now() });
        return;
      }
      const { done, note } = await runStep(state);
      state = { ...state, steps: state.steps + 1, lastNote: note, updatedAt: now() };
      await store.setJSON(`jobs/${jobId}`, { ...state, status: done ? 'done' : 'running' });
      if (done) return;
    }
  };
}

// netlify/functions/console-job-status.mts
export const makeStatus = ({ store, staleMs = 2 * 60_000, now = Date.now }) => async (req, context) => {
  const job = await store.get(`jobs/${context.params.id}`, { type: 'json' });
  if (!job) return Response.json({ error: 'not found' }, { status: 404 });
  const stalled = job.status === 'running' && now() - job.updatedAt > staleMs;
  return Response.json({ status: stalled ? 'stalled' : job.status, steps: job.steps, lastNote: job.lastNote });
};
