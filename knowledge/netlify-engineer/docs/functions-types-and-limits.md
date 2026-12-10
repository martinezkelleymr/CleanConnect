# Netlify Functions: types, config and limits

Sources:
- https://docs.netlify.com/build/functions/overview/
- https://docs.netlify.com/build/functions/get-started/
- https://docs.netlify.com/build/functions/api/
- https://docs.netlify.com/build/functions/configuration/
- https://docs.netlify.com/build/functions/background-functions/
- https://docs.netlify.com/build/functions/scheduled-functions/
- https://docs.netlify.com/build/functions/streaming/

| Type | How | Limit |
|---|---|---|
| Synchronous | default export `(req: Request, context: Context) => Response` | **60 s** execution, 6 MB buffered response payload, 1024 MB memory |
| Streaming | return `new Response(ReadableStream)` | 60 s, **20 MB** response |
| Background | file name ends in `-background` (e.g. `job-background.mts`) **and/or** `export const config = { background: true }` | **15 min**; caller gets **202** immediately; return value ignored; available on all plans |
| Scheduled | `export const config = { schedule: "@hourly" }` (cron) | 30 s; runs on published deploys only |

- Files live in `netlify/functions/` (`[functions] directory` in netlify.toml to change). Name → URL `/.netlify/functions/<name>` unless `config.path` is set (e.g. `"/api/chat"`, can be an array, supports `:params`).
- `Context` gives `context.ip`, `context.geo`, `context.params`, `context.requestId`, `context.cookies`, `context.deploy`, `context.waitUntil(promise)` (finish work after responding).
- Environment: `Netlify.env.get("NAME")` or `process.env.NAME`.
- Bundling: `[functions] node_bundler = "esbuild"`, `included_files`, `external_node_modules`.
- **Rate limiting in code:** `export const config = { path: "/api/x", rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] } }` (window in seconds, 1–180; `action: "rate_limit"` (429) or `"rewrite"` with `to`). Free plan: **2 code-based rules** per project.
- **Background declaration (checked 2026-12-10):** `config.background` is a real field: `@netlify/functions` 7.0.0 types (`node_modules/@netlify/functions/dist/main.d.ts`, `BaseConfig.background?: boolean`: "the function runs in background (fire-and-forget) mode ... return value is discarded"; `NetlifyFunction` types a `background: true` config with a `BackgroundFetchHandler`). The `-background` file-name suffix is the documented classic form (page linked above). CleanConnect uses **both** on `agent-job-background.ts` (name suffix plus `config = { background: true }`), so it is a background function whichever mechanism the platform honors. docs.netlify.com was unreachable from the build session (network allow-list), so the suffix rule is not re-verified live: if Nell can open the page, confirm and drop this caveat.
