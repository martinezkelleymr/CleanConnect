// The per-request auth guard for Netlify Functions (decisions D6, D7, D10.3).
// Specs: docs/03-architecture.md section 5.2, docs/04-agent-console.md section 3, docs/06-security.md section 11.2.
// Reference implementation with tests: knowledge/supabase-auth-engineer/examples/02-function-guard.mjs.
//
// Two steps, in this order, on every request:
//   1. requireUser(req, { mode })  who is calling? Verifies the Bearer token ('claims' = signature check against the
//      project's public keys; 'user' = also asks the Auth server, which catches signed-out, deleted and banned users).
//   2. requireRole(ctx, role)      may they do this? Reads the role FRESH from public.profiles under RLS as the caller.
//      For super_admin it then also requires aal2, totp in amr and a verified TOTP factor, else 403 mfa_required.
//      The role check comes first, so a non-admin always gets "forbidden" and never learns that MFA exists.
//
// No secret key exists (D6): the client is built per request from the publishable key plus the caller's own token, so
// every read runs as the caller under RLS. Nothing is cached between requests: no module-level client, user, role or
// decision (warm Netlify instances serve different users; 06 F4).
//
// This file does not build HTTP responses. Every function returns a typed result { ok, status, code } that
// _lib/http.ts (the JSON error envelope) can wrap. 401 results should carry `WWW-Authenticate: Bearer`.
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';

export type Role = 'user' | 'pro' | 'host' | 'super_admin';
/** The roles are provisional (Marco may refine them). The database `check` is the source of truth. */
export const ROLES: readonly Role[] = ['user', 'pro', 'host', 'super_admin'];

export type GuardMode = 'claims' | 'user';
export type GuardCode =
  | 'no_token'
  | 'invalid_token'
  | 'forbidden'
  | 'mfa_required'
  | 'auth_unavailable'
  | 'internal';

/** Error codes follow the 03 section 4 table. */
export interface GuardFailure {
  ok: false;
  status: 401 | 403 | 500 | 503;
  code: GuardCode;
}

export type Aal = 'aal1' | 'aal2';
type Claims = Record<string, unknown>;

/** Who is calling, as verified by requireUser. The role is NOT known yet: call requireRole next. */
export interface GuardContext {
  /** A client built for THIS request: publishable key plus the caller's Bearer token. Reads and writes run under RLS. */
  sb: SupabaseClient;
  token: string;
  /** The verified `sub` claim (a UUID). */
  userId: string;
  email: string | null;
  /** The verified token payload. */
  claims: Claims;
  /** Exactly "aal2" counts as aal2; anything else, including a missing claim, is aal1. */
  aal: Aal;
  /** The token's session_id claim (a UUID), or null. The console cookie is bound to it. */
  sessionId: string | null;
  /** How the token was verified. */
  mode: GuardMode;
  /** The user object Auth returned. Set only in mode 'user' (or after requireRole fetched it for super_admin). */
  user: User | null;
}

/** A guard context plus the role read from public.profiles on this request. */
export interface Caller extends GuardContext {
  role: Role;
}

export type UserResult = { ok: true; ctx: GuardContext } | GuardFailure;
export type RoleResult = { ok: true; caller: Caller } | GuardFailure;

export interface GuardOptions {
  mode: GuardMode;
  /** Defaults to process.env. Injectable for tests. */
  env?: Record<string, string | undefined>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 16 * 1024;
/** The only signing algorithm we accept: the project's current key is ECC P-256 (docs/runbooks/jwt-signing-keys.md). */
const ALLOWED_ALG = 'ES256';
const KID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;

const fail = (status: GuardFailure['status'], code: GuardCode): GuardFailure => ({ ok: false, status, code });
const isRecord = (v: unknown): v is Claims => typeof v === 'object' && v !== null && !Array.isArray(v);

// ---------------------------------------------------------------- config (D6 as code)

/** A configuration failure. `variable` is a variable NAME (never a value) so the log line can point at it. */
export class ConfigError extends Error {
  constructor(
    message: string,
    readonly variable?: string,
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Decodes one base64url JWT segment to a plain object, or null (bad base64url, not JSON, not an object). */
function decodeSegment(segment: string | undefined): Claims | null {
  if (!segment) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** True for a value that is a Supabase secret key, or a JWT whose payload role is service_role. */
function isPrivilegedKey(value: string): boolean {
  const v = value.trim();
  if (v.startsWith('sb_secret_')) return true;
  if (!JWT_SHAPE.test(v)) return false;
  return decodeSegment(v.split('.')[1])?.role === 'service_role';
}

/**
 * Reads SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY. Refuses to run with a secret or service-role key present in the
 * environment, or with a key that is not a publishable one (D6: no secret key anywhere).
 * Two checks: by variable NAME (SUPABASE_SECRET*, SUPABASE_SERVICE_ROLE*), and by VALUE across the whole environment
 * (starts with "sb_secret_", or a JWT whose payload role is service_role), whatever the variable is called.
 * The errors carry at most a variable name, never a value.
 * The names are matched by pattern so this file never contains the forbidden bare names (CI scan, 03 section 4).
 */
export function readConfig(env: Record<string, string | undefined> = process.env): { url: string; key: string } {
  const url = env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const key = env.SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url) throw new ConfigError('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required', 'SUPABASE_URL');
  if (!key) throw new ConfigError('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required', 'SUPABASE_PUBLISHABLE_KEY');
  if (!key.startsWith('sb_publishable_')) {
    throw new ConfigError('SUPABASE_PUBLISHABLE_KEY must be a publishable key', 'SUPABASE_PUBLISHABLE_KEY');
  }
  for (const [name, value] of Object.entries(env)) {
    if (!value) continue;
    if (/^SUPABASE_(?:SECRET|SERVICE_ROLE)/.test(name)) {
      throw new ConfigError(`${name} must not be set (D6: no secret key anywhere)`, name);
    }
    if (isPrivilegedKey(value)) {
      throw new ConfigError(`${name} must not hold a secret or service-role key (D6: no secret key anywhere)`, name);
    }
  }
  return { url, key };
}

/** A request id for log lines: Netlify's header, shape-checked so a caller cannot inject text into the log. */
function requestIdOf(req: Request): string {
  const id = req.headers.get('x-nf-request-id') ?? req.headers.get('x-request-id') ?? '';
  return /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : 'none';
}

/** One fixed line: the event name, the request id and, when known, the variable NAME. Never a value. */
function logConfigInvalid(req: Request, error: unknown): void {
  const name = error instanceof ConfigError ? error.variable : undefined;
  const variable = name && /^[A-Za-z0-9_]{1,64}$/.test(name) ? ` variable=${name}` : '';
  console.error(`guard_config_invalid request_id=${requestIdOf(req)}${variable}`);
}

// ---------------------------------------------------------------- small pure helpers

/** Only the Authorization header, never a cookie or query string (no CSRF surface). */
export function bearerToken(req: Request): { token: string } | GuardFailure {
  const header = req.headers.get('authorization');
  const match = header?.match(/^Bearer ([^\s]+)$/i);
  if (!match) return fail(401, 'no_token');
  const token = match[1] as string;
  if (token.length > MAX_TOKEN_LENGTH || !JWT_SHAPE.test(token)) return fail(401, 'invalid_token');
  return { token };
}

/** Only the exact string "aal2" is aal2. A missing or odd claim counts as aal1. */
export const aalOf = (claims: unknown): Aal => (isRecord(claims) && claims.aal === 'aal2' ? 'aal2' : 'aal1');

/**
 * True when the amr claim, an array of { method, timestamp } (most recent first), lists "totp".
 * Defense in depth next to aal: a session that reached aal2 another way (phone, recovery code) fails.
 * The plain-string form of amr (RFC 8176) only appears with custom access-token hooks, which we do not use: refused.
 */
export const amrHasTotp = (claims: unknown): boolean =>
  isRecord(claims) &&
  Array.isArray(claims.amr) &&
  claims.amr.some((entry: unknown) => isRecord(entry) && entry.method === 'totp');

/** True when the user has a TOTP factor that finished enrollment. A recovery-code factor is born verified, so the type matters. */
export const hasVerifiedTotp = (user: { factors?: unknown } | null | undefined): boolean =>
  Array.isArray(user?.factors) &&
  user.factors.some((f: unknown) => isRecord(f) && f.factor_type === 'totp' && f.status === 'verified');

/**
 * Maps an error from supabase-js to a status. 401: Auth refused the token (expired, tampered, revoked, user gone).
 * 503: anything we cannot read as a clear refusal (network, JWKS fetch, 5xx, 429, timeouts, odd errors). Fail closed.
 */
function authErrorStatus(error: unknown): 401 | 503 {
  if (!isRecord(error) && !(error instanceof Error)) return 503;
  const e = error as { name?: unknown; status?: unknown };
  if (e.name === 'AuthRetryableFetchError') return 503;
  const status = typeof e.status === 'number' ? e.status : NaN;
  if (!Number.isInteger(status) || status < 400) return 503;
  if (status >= 500 || status === 408 || status === 429) return 503;
  return 401;
}

const authFailure = (error: unknown): GuardFailure =>
  authErrorStatus(error) === 503 ? fail(503, 'auth_unavailable') : fail(401, 'invalid_token');

/** Identity checks on verified claims. All required, in both modes. */
function claimsAreValid(claims: Claims, url: string): boolean {
  const now = Math.floor(Date.now() / 1000);
  return (
    claims.aud === 'authenticated' && // a string, not an array, not another audience
    claims.iss === `${url}/auth/v1` && // this project only
    claims.role === 'authenticated' && // not anon, not any other database role
    typeof claims.sub === 'string' &&
    UUID.test(claims.sub) &&
    claims.is_anonymous !== true && // anonymous sign-ins are off; refuse anyway
    typeof claims.exp === 'number' &&
    claims.exp > now // getClaims checks this too; belt and braces
  );
}

/**
 * Looks at the token's header and payload ourselves, BEFORE supabase-js sees it, and returns false for anything that
 * is not an ES256 token with a plausible kid. Why: auth-js 2.120.0 getClaims() quietly falls back to a network call
 * (GET /auth/v1/user) when alg is missing, "none", HS*, or anything it cannot pick a key for, or when kid is missing.
 * A forged token must never make this function call Supabase Auth, and RS256/EdDSA tokens must be 401, not 503.
 * The project's current signing key is ECC P-256 (ES256); if it ever rotates to RS256, change ALLOWED_ALG together
 * with the runbook (docs/runbooks/jwt-signing-keys.md).
 *
 * Accepted for now: a well-shaped ES256 token with a kid the project does not have (a forger can pick any kid).
 * auth-js then makes one JWKS fetch and, finding no key, one GET /auth/v1/user, which answers 401. auth-js never
 * caches a JWKS miss, so a forger costs one JWKS fetch plus one /user call on EVERY request. Expired tokens never get
 * that far: getClaims checks exp first. TODO before the first ordinary claims-mode route ships (none does today): keep
 * the public JWKS in the module, refetch at most once per 60 s on an unknown kid, answer 401 locally if still unknown,
 * pass { jwks } to getClaims, and expect 0 /user calls in the test (docs/runbooks/jwt-signing-keys.md). Mitigations: the per-IP rate limits on the routes and Auth's own limit on /user.
 * We could also pin the kid list, but that breaks on rotation; revisit if abuse shows up in the logs.
 */
function hasAcceptableHeader(token: string): boolean {
  const [h, p] = token.split('.');
  const header = decodeSegment(h);
  const payload = decodeSegment(p);
  return (
    header !== null &&
    payload !== null &&
    header.alg === ALLOWED_ALG &&
    typeof header.kid === 'string' &&
    KID_SHAPE.test(header.kid)
  );
}

// ---------------------------------------------------------------- step 1: who is calling

export async function requireUser(req: Request, opts: GuardOptions): Promise<UserResult> {
  let url: string;
  let key: string;
  try {
    ({ url, key } = readConfig(opts.env ?? process.env));
  } catch (error) {
    logConfigInvalid(req, error); // the name of the variable at most, never a value
    return fail(500, 'internal'); // misconfigured (or a forbidden key is present): never run, never explain to the caller
  }

  const bearer = bearerToken(req);
  if ('ok' in bearer) return bearer;
  const { token } = bearer;

  // Forged or odd tokens stop here, with no Supabase call at all (see hasAcceptableHeader).
  if (!hasAcceptableHeader(token)) return fail(401, 'invalid_token');

  let sb: SupabaseClient;
  try {
    // A NEW client per request. Never a module-level one.
    sb = createClient(url, key, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  } catch {
    return fail(500, 'internal');
  }

  // 1. Signature and expiry. getClaims verifies against the project's public keys (JWKS), with no Auth round trip.
  let claims: Claims;
  try {
    const { data, error } = await sb.auth.getClaims(token);
    if (error) return authFailure(error);
    if (!isRecord(data?.claims)) return fail(401, 'invalid_token');
    claims = data.claims;
  } catch {
    return fail(503, 'auth_unavailable'); // JWKS or network failure surfaced as a throw: fail closed
  }

  // 2. Identity checks.
  if (!claimsAreValid(claims, url)) return fail(401, 'invalid_token');
  const userId = claims.sub as string;

  // 3. super_admin routes: also ask Auth (catches signed-out, deleted and banned users that a valid JWT would hide).
  let user: User | null = null;
  if (opts.mode === 'user') {
    const fetched = await fetchUser(sb, token, userId);
    if ('ok' in fetched) return fetched;
    user = fetched.user;
  }

  return {
    ok: true,
    ctx: {
      sb,
      token,
      userId,
      email: typeof claims.email === 'string' ? claims.email : (user?.email ?? null),
      claims,
      aal: aalOf(claims),
      sessionId: typeof claims.session_id === 'string' && UUID.test(claims.session_id) ? claims.session_id : null,
      mode: opts.mode,
      user,
    },
  };
}

/** getUser asks the Auth server. Treat it as rate limited per IP (06 section 9.1): once per request, super_admin routes only. */
async function fetchUser(sb: SupabaseClient, token: string, userId: string): Promise<{ user: User } | GuardFailure> {
  try {
    const { data, error } = await sb.auth.getUser(token);
    if (error) return authFailure(error);
    const u = data?.user;
    if (!u || typeof u.id !== 'string' || !UUID.test(u.id)) return fail(401, 'invalid_token');
    if (u.id.toLowerCase() !== userId.toLowerCase() || u.aud !== 'authenticated' || u.is_anonymous === true) {
      return fail(401, 'invalid_token');
    }
    return { user: u };
  } catch {
    return fail(503, 'auth_unavailable');
  }
}

// ---------------------------------------------------------------- step 2: may they do this

/**
 * Reads the role fresh from public.profiles as the caller (RLS lets a caller see only their own row), then checks it.
 * Never from user_metadata, app_metadata, a JWT claim, the request body or a cache.
 * `role` may be one role or a list. When the caller's role is super_admin, D10.3 applies:
 * aal2 + totp in amr + a verified TOTP factor on the user, else 403 mfa_required.
 */
export async function requireRole(ctx: GuardContext, role: Role | readonly Role[]): Promise<RoleResult> {
  const allowed: readonly Role[] = typeof role === 'string' ? [role] : role;

  // 1. The role, fresh. Any error from this query is 503, never "no role".
  let rows: unknown;
  try {
    const res = await ctx.sb.from('profiles').select('role').eq('id', ctx.userId);
    if (res.error) return fail(503, 'auth_unavailable');
    rows = res.data;
  } catch {
    return fail(503, 'auth_unavailable');
  }
  if (!Array.isArray(rows) || rows.length > 1) return fail(503, 'auth_unavailable');
  if (rows.length === 0) return fail(403, 'forbidden'); // no profile row: fail closed
  const found = isRecord(rows[0]) ? rows[0].role : undefined;
  if (typeof found !== 'string') return fail(503, 'auth_unavailable');

  // 2. The role check comes BEFORE any MFA check: a non-admin must never learn that a second factor exists.
  const callerRole = ROLES.find((r) => r === found);
  if (!callerRole || !allowed.includes(callerRole)) return fail(403, 'forbidden');

  let user = ctx.user;
  if (callerRole === 'super_admin') {
    // 3. D10.3: TOTP verified in THIS session. Checked on every request, never cached.
    //    The token's aal and amr come from the verified claims; the factor list comes from the Auth server.
    if (aalOf(ctx.claims) !== 'aal2' || !amrHasTotp(ctx.claims)) return fail(403, 'mfa_required');
    if (!user) {
      // A super_admin action reached us in 'claims' mode: ask Auth now (a factor unenrolled after login keeps aal2 until the next refresh).
      const fetched = await fetchUser(ctx.sb, ctx.token, ctx.userId);
      if ('ok' in fetched) return fetched;
      user = fetched.user;
    }
    if (!hasVerifiedTotp(user)) return fail(403, 'mfa_required');
    // The console cookie is bound to the Auth session, so a token without a session_id cannot be used here.
    if (!ctx.sessionId) return fail(401, 'invalid_token');
  }

  return { ok: true, caller: { ...ctx, user, role: callerRole } };
}

// ---------------------------------------------------------------- convenience

/**
 * requireUser then requireRole in one call. Super_admin routes always use mode 'user' (Auth asked on every request).
 * Order inside a handler (03 section 5.2): kill switch, then this, then the console cookie, rate limit, validation.
 */
export async function guard(
  req: Request,
  opts: { role: Role | readonly Role[]; mode?: GuardMode; env?: GuardOptions['env'] },
): Promise<RoleResult> {
  const roles: readonly Role[] = typeof opts.role === 'string' ? [opts.role] : opts.role;
  const mode: GuardMode = roles.includes('super_admin') ? 'user' : (opts.mode ?? 'claims');
  const who = await requireUser(req, { mode, env: opts.env });
  if (!who.ok) return who;
  return requireRole(who.ctx, opts.role);
}
