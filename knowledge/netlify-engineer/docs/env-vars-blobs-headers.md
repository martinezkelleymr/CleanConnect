# Environment variables, Netlify Blobs, headers

Sources:
- https://docs.netlify.com/build/environment-variables/overview/
- https://docs.netlify.com/build/environment-variables/get-started/
- https://docs.netlify.com/build/data-and-storage/netlify-blobs/
- https://docs.netlify.com/manage/routing/headers/

## Environment variables
- Set in the UI, CLI (`netlify env:set NAME value --scope functions --secret`) or API. **Scopes:** Builds, Functions, Runtime, Post processing. Give secrets the **Functions** scope only. Values can differ per deploy context (production, deploy-preview, branch-deploy, dev).
- Mark secrets **"Contains secret values"**: Netlify masks them in logs and secret scanning fails a build that writes them into output files.
- Variables declared in `netlify.toml` are visible in the repo and only reach builds: never put secrets there.
- Changing env vars needs a **new deploy** to take effect for functions.
- Limit: total env vars available to a function ~4 KB (AWS Lambda limit).

## Netlify Blobs
- Key/value store for files and JSON: `import { getStore } from "@netlify/blobs"`; `const store = getStore("console-jobs")` (site-wide) or `getDeployStore()` (per deploy).
- `await store.setJSON(key, value)`, `await store.get(key, { type: "json" })`, `store.delete(key)`, `store.list({ prefix })`, `setJSON(key, v, { onlyIfNew: true })` / `onlyIfMatch: etag` for conditional writes.
- **Consistency:** eventual by default (changes propagate within **60 s**); `getStore({ name, consistency: "strong" })` for read-after-write, used for job progress and approvals.
- Limits: key ≤ 600 bytes, object ≤ 5 GB. Data is in your Netlify account; don't store secrets in it.

## Headers
- In `netlify.toml`:
  ```toml
  [[headers]]
    for = "/*"
    [headers.values]
      Strict-Transport-Security = "max-age=63072000; includeSubDomains; preload"
      X-Content-Type-Options = "nosniff"
  ```
  or a `_headers` file in the publish directory. Header rules apply to static files; set headers on function responses in code.
- `/sw.js` needs `Cache-Control: no-cache`; hashed assets `public, max-age=31536000, immutable`; `/manifest.webmanifest` `Content-Type: application/manifest+json`.
