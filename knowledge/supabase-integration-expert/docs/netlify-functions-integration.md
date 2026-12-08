# Netlify Functions for server-side Supabase calls

Sources:
- https://docs.netlify.com/build/functions/get-started/
- https://docs.netlify.com/build/functions/overview/
- https://docs.netlify.com/build/environment-variables/overview/

- A function is a file in `netlify/functions/` (e.g. `netlify/functions/hello.mts`, or `hello/index.mts`). If `items.js` and `items.ts` both exist, the JS one deploys.
- Modern signature: default export receiving a web `Request` and Netlify `Context`, returning a web `Response`; route with `export const config = { path: "/api/hello" }`.
  ```ts
  import type { Config, Context } from "@netlify/functions"
  export default async (req: Request, context: Context) => new Response("Hello, world!")
  export const config: Config = { path: "/hello" }
  ```
- Types come from `npm install @netlify/functions`. Local dev: `netlify dev` (CLI) or `@netlify/vite-plugin`.
- Read secrets with `Netlify.env.get("SUPABASE_SECRET_KEY")` (or `process.env`). Mark them secret and give them the **Functions** scope only, so they never reach the build output or the browser.
- Synchronous functions time out after **60 s** (see netlify-engineer knowledge for background/scheduled limits).
- CleanConnect pattern: the browser sends its Supabase access token; the function verifies it with `auth.getUser(token)`, then uses a **secret-key client only for the specific privileged write**, never echoing service-role data back without filtering.
