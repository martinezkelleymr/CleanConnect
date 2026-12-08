// Example 2: the per-request auth guard for a Netlify Function (decisions D6 and D7).
// Sources: https://supabase.com/docs/guides/auth/jwts (verifying a JWT)
//          https://supabase.com/docs/reference/javascript/auth-getuser
//          https://supabase.com/docs/guides/database/postgres/row-level-security
// No secret key exists: the guard uses the publishable key plus the caller's own Bearer token, so every
// read runs as the caller under RLS. The three steps for a super_admin action:
//   1. take the Bearer token (401 if missing),
//   2. getUser: ask the Auth server (GET /auth/v1/user), which also catches revoked sessions (401 if refused),
//   3. read the role FRESH from public.profiles under RLS (403 unless super_admin).
// It calls the REST endpoints with fetch so the example needs no dependency; in the app,
// supabase-js does the same with createClient(url, publishableKey, { global: { headers: { Authorization } },
// auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }).
// For ordinary (non-admin) requests, replace step 2 with supabase.auth.getClaims(token): local JWKS check, no network.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reply = (status, error) =>
  Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });

// D6 as code: refuse to run with a secret or service-role key present, or with a non-publishable key.
export function readConfig(env) {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required');
  if (!key.startsWith('sb_publishable_')) throw new Error('SUPABASE_PUBLISHABLE_KEY must be a publishable key');
  for (const name of ['SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (env[name]) throw new Error(`${name} must not be set (D6: no secret key anywhere)`);
  }
  return { url, key };
}

// Returns { ok: true, user, role } or { ok: false, response }. `deps.fetch` is injected so tests make no network calls.
export async function requireSuperAdmin(request, deps = {}) {
  const { url, key } = readConfig(deps.env ?? process.env);
  const doFetch = deps.fetch ?? globalThis.fetch;

  const token = request.headers.get('authorization')?.match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/)?.[1];
  if (!token) return { ok: false, response: reply(401, 'unauthorized') };

  const headers = { apikey: key, authorization: `Bearer ${token}`, accept: 'application/json' };

  // 2. getUser: expired, tampered (403 bad_jwt) and revoked tokens are all refused here.
  let authRes;
  try {
    authRes = await doFetch(new URL('/auth/v1/user', url), { headers });
  } catch {
    return { ok: false, response: reply(503, 'auth_unavailable') }; // fail closed
  }
  if (authRes.status === 401 || authRes.status === 403) return { ok: false, response: reply(401, 'unauthorized') };
  if (!authRes.ok) return { ok: false, response: reply(503, 'auth_unavailable') };
  const user = await authRes.json();
  if (typeof user?.id !== 'string' || !UUID.test(user.id)) return { ok: false, response: reply(401, 'unauthorized') };

  // 3. The role comes from the table, under RLS, as the caller. Never from the token, user_metadata or app_metadata.
  let profRes;
  try {
    profRes = await doFetch(new URL(`/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(user.id)}`, url), { headers });
  } catch {
    return { ok: false, response: reply(503, 'auth_unavailable') };
  }
  if (!profRes.ok) return { ok: false, response: reply(503, 'auth_unavailable') };
  const rows = await profRes.json();
  const role = Array.isArray(rows) && rows.length === 1 ? rows[0].role : null;
  if (role !== 'super_admin') return { ok: false, response: reply(403, 'forbidden') };

  return { ok: true, user: { id: user.id, email: user.email }, role };
}

// Wrap a function handler. Every admin function does this on every request.
export const withSuperAdmin = (handler, deps) => async (request, context) => {
  const guard = await requireSuperAdmin(request, deps);
  if (!guard.ok) return guard.response;
  return handler(request, { ...context, user: guard.user });
};

// Demo handler (a real one would be e.g. /api/console/agents).
export default withSuperAdmin(async (_request, { user }) => Response.json({ ok: true, userId: user.id }));
export const config = { path: '/api/console/ping' };
