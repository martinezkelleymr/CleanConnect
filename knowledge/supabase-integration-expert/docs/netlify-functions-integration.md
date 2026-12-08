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
- Read env vars with `Netlify.env.get("SUPABASE_URL")` (or `process.env`). Secrets (Stripe, Anthropic, GitHub, console) are marked secret with the **Functions** scope only, so they never reach the build output or the browser. `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are the only Supabase variables (decision D6); there is no Supabase secret key.
- Synchronous functions time out after **60 s** (see netlify-engineer knowledge for background/scheduled limits).
- CleanConnect pattern (D6): the browser sends its Supabase access token; the function verifies it (`getClaims()` for ordinary requests, `auth.getUser(token)` for super_admin actions, which also catches revoked sessions), then builds a client **per request** with the publishable key and `global.headers.Authorization = Bearer <token>` and does its reads and writes as the user under RLS. Trusted writes use a narrow `security definer` RPC. Treat an empty PATCH result (200 with `[]`) as 404. Verifying callers and roles is owned by `supabase-auth-engineer`; see `examples/02-verify-user.mjs`.
