// Example 2: the per-request auth guard for a Netlify Function (decisions D6, D7 and D14).
// Sources: https://supabase.com/docs/guides/auth/jwts (verifying a JWT)
//          https://supabase.com/docs/reference/javascript/auth-getuser
//          https://supabase.com/docs/guides/database/postgres/row-level-security
//          https://supabase.com/docs/guides/auth/auth-mfa (the aal claim; aal1 or aal2, a missing claim is aal1; used only by the opt-in restore path)
// No secret key exists: the guard uses the publishable key plus the caller's own Bearer token, so every
// read runs as the caller under RLS. The steps for a super_admin action (decision D14, 2026-12-12: no TOTP):
//   1. take the Bearer token (401 if missing),
//   2. getUser: ask the Auth server (GET /auth/v1/user), which also catches revoked sessions (401 if refused).
//      aal1 is enough: aal, amr and factors are NOT checked, and an aal2 token passes too,
//   3. read the role FRESH from public.profiles under RLS (403 forbidden unless super_admin; a query error is 503).
// No route returns mfa_required (the code stays reserved). On success the guard returns the user, the role and the token's
// session_id (the console cookie is bound to sub and session_id; the cookie has no aal field).
//
// RESTORE PATH (D14 "Turning TOTP back on later", step b; only after the lead records a new decision, with enrolled
// authenticators and security-expert sign-off): pass { requireTotp: true } and step 4 runs, as in D10.3 (superseded by D14):
//   4. aal2: the token's aal claim must be "aal2" (a missing claim counts as aal1) AND the amr claim (an array of
//      { method, timestamp }) must contain method "totp" AND getUser's user.factors must list a verified totp
//      factor, else 403 mfa_required. The role check runs first, so a non-admin always gets
//      "forbidden" and never learns that a second factor exists. The factor check matters because after a factor
//      is unenrolled, tokens drop to aal1 only at the next refresh. The result then also carries aal.
// The real guard has no such switch: restoring it there is Vera's change; this flag only keeps the tested design alive.
// It calls the REST endpoints with fetch so the example needs no dependency; in the app,
// supabase-js does the same with createClient(url, publishableKey, { global: { headers: { Authorization } },
// auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }).
// For ordinary (non-admin) requests, replace step 2 with supabase.auth.getClaims(token): local JWKS check, no network.
//
// Identity checks after getUser succeeds (the Auth server has verified the signature, so the token's
// payload can be trusted): aud, role, is_anonymous and a UUID id/sub on the user and the claims, and
// iss === `${SUPABASE_URL}/auth/v1`. This rejects tokens minted for another project or audience and
// anonymous sessions (they are real, signed-in users that have no email, and must never reach admin code).
// Nothing is cached between requests: every call asks Auth and reads the role again.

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

// The token payload, decoded WITHOUT verifying the signature (getUser has just verified it). null if unreadable.
export function decodeClaims(token) {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' && !Array.isArray(claims) ? claims : null;
  } catch {
    return null;
  }
}

// True only for a real, non-anonymous, signed-in user of THIS project.
export function isAuthenticatedUser(user, claims, supabaseUrl) {
  const iss = `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
  return typeof user?.id === 'string' && UUID.test(user.id)
    && user.aud === 'authenticated' && user.is_anonymous !== true
    && claims !== null
    && claims.iss === iss
    && claims.aud === 'authenticated'
    && claims.role === 'authenticated'
    && typeof claims.sub === 'string' && UUID.test(claims.sub) && claims.sub.toLowerCase() === user.id.toLowerCase()
    && claims.is_anonymous !== true;
}

// The token's aal: only the exact string "aal2" counts; anything else, including a missing claim, is aal1.
export const aalOf = (claims) => (claims?.aal === 'aal2' ? 'aal2' : 'aal1');

// True when the token's amr claim (authentication methods, most recent first: [{ method, timestamp }, ...]) lists "totp".
// Defense in depth with aal: a session that reached aal2 some other way (a phone or recovery-code factor, which we do not use) fails.
export const amrHasTotp = (claims) =>
  Array.isArray(claims?.amr) && claims.amr.some((entry) => entry?.method === 'totp');

// True when the user has at least one TOTP factor that finished enrollment (status "verified"). Unverified ones do not count.
export const hasVerifiedTotp = (user) =>
  Array.isArray(user?.factors) && user.factors.some((f) => f?.factor_type === 'totp' && f?.status === 'verified');

// Returns { ok: true, user, role, session_id } (plus aal when deps.requireTotp) or { ok: false, response }.
// `deps.fetch` is injected so tests make no network calls. `deps.requireTotp` is the D14 restore path, off by default.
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
  let user;
  try {
    user = await authRes.json();
  } catch {
    return { ok: false, response: reply(503, 'auth_unavailable') };
  }
  const claims = decodeClaims(token);
  if (!isAuthenticatedUser(user, claims, url)) return { ok: false, response: reply(401, 'unauthorized') };
  // The console cookie is bound to the Auth session, so a token without a session_id cannot be used here (fail closed).
  if (typeof claims.session_id !== 'string' || !UUID.test(claims.session_id)) return { ok: false, response: reply(401, 'unauthorized') };

  // 3. The role comes from the table, under RLS, as the caller. Never from the token, user_metadata or app_metadata.
  //    A failed query is NOT "no role": it is 503. Only a clean answer with no row means "no profile" (403).
  let rows;
  try {
    const profRes = await doFetch(new URL(`/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(user.id)}`, url), { headers });
    if (!profRes.ok) return { ok: false, response: reply(503, 'auth_unavailable') };
    rows = await profRes.json();
  } catch {
    return { ok: false, response: reply(503, 'auth_unavailable') };
  }
  if (!Array.isArray(rows) || rows.length > 1) return { ok: false, response: reply(503, 'auth_unavailable') };
  if (rows.length === 0) return { ok: false, response: reply(403, 'forbidden') };
  const role = rows[0]?.role;
  if (typeof role !== 'string') return { ok: false, response: reply(503, 'auth_unavailable') };
  if (role !== 'super_admin') return { ok: false, response: reply(403, 'forbidden') };   // before any MFA step: no hint to non-admins

  const result = { ok: true, user: { id: user.id, email: user.email }, role, session_id: claims.session_id };
  if (!deps.requireTotp) return result;   // D14: aal1 is enough

  // 4. Restore path (D10.3 design): TOTP verified in THIS session (aal2, with totp in amr) and a verified factor still enrolled. All three, on every request, never cached.
  const aal = aalOf(claims);
  if (aal !== 'aal2' || !amrHasTotp(claims) || !hasVerifiedTotp(user)) return { ok: false, response: reply(403, 'mfa_required') };
  return { ...result, aal };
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
