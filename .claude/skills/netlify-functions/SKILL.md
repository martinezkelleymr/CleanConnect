---
name: netlify-functions
description: "Write and configure Netlify Functions for CleanConnect: synchronous (60 s), streaming (60 s/20 MB), background (15 min, 202) and scheduled functions. Use when adding or changing anything in netlify/functions/."
---

# Netlify Functions

## Types and limits
| Type | Limit | Config |
|---|---|---|
| Synchronous | 60 s, not configurable | `export const config = { path: "/api/x", method: "POST" }` |
| Streaming | 60 s, 20 MB response | Return `new Response(readableStream)` |
| Background | 15 min; the caller gets `202` at once | `config.background = true` (available on the Free plan) |
| Scheduled | cron | `config.schedule = "@daily"` (or a cron string) |

## Conventions
- One function per route, at `netlify/functions/<name>.ts`. Shared code goes in `netlify/functions/_lib/`.
- Order of work in every handler: **kill switch → auth → rate limit → validate input → do work → respond**.
- Read secrets with `Netlify.env.get("NAME")` or `process.env.NAME`, inside the handler. Never return them.
- Rate limits: the Free plan has **2 code-based `rateLimit` rules per project**, reserved for `/api/console/login` and `/api/agent-chat`. Everything else uses counters in Blobs (`rate-limits` store, strong consistency).
- Background jobs: the starter function writes `{status:"queued"}` to Blobs and triggers the background function with an HMAC-signed internal request. The background function writes progress with `consistency: "strong"` and stops cleanly before 15 min.
- Return JSON errors in the form `{ error: "code" }` with the right status (400/401/403/404/409/429/500).
- Test locally with `netlify dev`. Unit-test the handler logic by importing it directly.

Reference: `docs/03-architecture.md` §3 and `docs/04-agent-console.md` §5.
