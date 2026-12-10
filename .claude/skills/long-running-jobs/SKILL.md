---
name: long-running-jobs
description: "Run multi-step agent work within Netlify limits: a starter function, a 15-minute background function, progress in Netlify Blobs, client polling, stall detection and resumable checkpoints. Use for any job that may exceed 60 seconds."
---

# Long-running jobs on Netlify

1. **Start** (`POST /api/agent-job`, synchronous): auth → rate limit (Blobs) → create `jobId` → write `{status:"queued", createdAt}` to the `agent-jobs` store (strong consistency) → `fetch("/api/agent-job-background", { body: {jobId, ts}, headers: { "x-job-sig": HMAC(JOB_SIGNING_SECRET, `${jobId}.${ts}`) } })` → return `{ jobId }`.
2. **Run** (file name ends in `-background` and `config = { background: true }`, 15-minute limit):
   - Verify the signature: recompute the HMAC over `${jobId}.${ts}` and compare in constant time. Reject a `ts` more than 60 s in the past or more than 5 s in the future.
   - Run only if `status` is `queued`: flip it to `running` once, with a strongly consistent Blobs conditional write (`onlyIfMatch` ETag). If the write fails, another run owns the job: stop.
   - Then the tool loop with streaming Claude calls → after each step append an event `{t, type, text}` and set `updatedAt`.
   - Cap the work with a task budget or a maximum number of iterations.
   - **Stop by about 13 minutes:** save the message history as a checkpoint and set `status:"paused"` so the human can resume it.
   - On finish: `status:"proposal_ready"` (with `proposalId`), or `done`, or `error` (with a safe code).
3. **Poll** (`GET /api/jobs/:id`): the client polls every 2–3 s, backing off to 10 s, and renders new events.
4. **Stall detection:** if `status` is `running` and `updatedAt` is more than 2 minutes old, report `stalled` and offer a retry from the checkpoint.
5. Keep job records ≤ 1 MB. Store large artifacts (diffs) as separate keys.
6. If jobs routinely need more than 15 minutes, propose an ADR for moving the loop to Claude Managed Agents; the commit flow stays in Netlify.
