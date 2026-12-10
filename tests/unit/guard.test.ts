// @vitest-environment node
// Tests for netlify/functions/_lib/guard.ts with supabase-js mocked: no network, no real Supabase (docs/05).
// The mocked "world" plays the Auth server and PostgREST with RLS: a caller sees only their own profile row.
import { AuthApiError, AuthInvalidJwtError, AuthRetryableFetchError } from '@supabase/auth-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = { data: unknown; error: unknown };
interface Call {
  fn: 'getClaims' | 'getUser' | 'profiles';
  token: string;
  args?: unknown[];
}

const world = vi.hoisted(() => ({
  calls: [] as Array<{ fn: 'getClaims' | 'getUser' | 'profiles'; token: string; args?: unknown[] }>,
  clients: [] as Array<{ url: string; key: string; opts: unknown }>,
  createClientThrows: false,
  // Plays Supabase. Each can be replaced per test; beforeEach restores the defaults.
  getClaims: (async () => ({ data: null, error: null })) as (token: string) => Promise<unknown>,
  getUser: (async () => ({ data: null, error: null })) as (token: string) => Promise<unknown>,
  profiles: (async () => ({ data: [], error: null })) as (token: string, col: string, val: unknown) => Promise<unknown>,
}));

vi.mock('@supabase/supabase-js', async (importActual) => ({
  ...(await importActual<typeof import('@supabase/supabase-js')>()),
  createClient: (url: string, key: string, opts: { global: { headers: { Authorization: string } } }) => {
    if (world.createClientThrows) throw new Error('bad url');
    world.clients.push({ url, key, opts });
    const token = opts.global.headers.Authorization.replace(/^Bearer /, '');
    return {
      auth: {
        getClaims: async (t: string) => {
          world.calls.push({ fn: 'getClaims', token: t });
          return world.getClaims(t);
        },
        getUser: async (t: string) => {
          world.calls.push({ fn: 'getUser', token: t });
          return world.getUser(t);
        },
      },
      from: (table: string) => ({
        select: (cols: string) => ({
          eq: async (col: string, val: unknown) => {
            world.calls.push({ fn: 'profiles', token, args: [table, cols, col, val] });
            return world.profiles(token, col, val);
          },
        }),
      }),
    };
  },
}));

const { guard, requireRole, requireUser, readConfig, aalOf, amrHasTotp, hasVerifiedTotp } = await import(
  '../../netlify/functions/_lib/guard'
);
import type { GuardContext, GuardFailure } from '../../netlify/functions/_lib/guard';

const URL_ = 'https://proj.supabase.test';
const KEY = 'sb_publishable_test';
const ISS = `${URL_}/auth/v1`;
const env = { SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: KEY };
const SESSION = '33333333-3333-3333-3333-333333333333';
const ids = {
  admin: '11111111-1111-1111-1111-111111111111',
  user: '22222222-2222-2222-2222-222222222222',
  pro: '55555555-5555-5555-5555-555555555555',
  host: '66666666-6666-6666-6666-666666666666',
};
type Who = keyof typeof ids;
const AMR_PASSWORD = [{ method: 'password', timestamp: 1796774000 }];
const AMR_TOTP = [
  { method: 'totp', timestamp: 1796774100 },
  { method: 'password', timestamp: 1796774000 },
];
const TOTP_OK = { id: '44444444-4444-4444-4444-444444444444', factor_type: 'totp', status: 'verified' };

// A JWT-shaped token with a readable payload. The mocked Auth server decides what it means.
const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const claimsFor = (who: Who | string, extra: Record<string, unknown> = {}) => ({
  name: who,
  sub: ids[who as Who] ?? ids.admin,
  email: `${who}@example.test`,
  aud: 'authenticated',
  role: 'authenticated',
  iss: ISS,
  exp: Math.floor(Date.now() / 1000) + 3600,
  is_anonymous: false,
  session_id: SESSION,
  aal: who === 'admin' ? 'aal2' : 'aal1',
  amr: who === 'admin' ? AMR_TOTP : AMR_PASSWORD,
  ...extra,
});
// `aal: undefined` in `extra` drops the claim (JSON omits undefined): a token with no aal claim.
// The header is what a real project token has: ES256 and a kid. The guard refuses anything else before calling Supabase.
const KID = '8ef9ceab-a688-4f92-b370-835145c1ba30';
const header = (extra: Record<string, unknown> = {}) => b64({ alg: 'ES256', typ: 'JWT', kid: KID, ...extra });
const mint = (who: Who | string, extra: Record<string, unknown> = {}) => `${header()}.${b64(claimsFor(who, extra))}.s`;
const payloadOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1] as string, 'base64url').toString('utf8'));

// getUser: the Auth server's GET /auth/v1/user.
const defaultGetUser = async (token: string): Promise<unknown> => {
    const c = payloadOf(token);
    if (c.name === 'expired') return { data: { user: null }, error: new AuthApiError('token is expired', 401, 'bad_jwt') };
    if (c.name === 'tampered') return { data: { user: null }, error: new AuthApiError('invalid JWT', 403, 'bad_jwt') };
    if (c.name === 'revoked403') return { data: { user: null }, error: new AuthApiError('Session does not exist', 403, 'session_not_found') };
    if (c.name === 'revoked401') return { data: { user: null }, error: new AuthApiError('session not found', 401, 'session_not_found') };
    const id = ids[c.name as Who] ?? ids.admin;
    return ok({
      user: {
        id,
        aud: 'authenticated',
        role: 'authenticated',
        is_anonymous: false,
        email: `${c.name}@example.test`,
        factors: factors[id],
        // The ordinary user claims super_admin in every user-editable place: the guard must ignore all of it.
        app_metadata: { role: 'super_admin' },
        user_metadata: { role: 'super_admin' },
      },
    });
  };

let roles: Record<string, string | undefined>;
let factors: Record<string, unknown>;

const reqWith = (token: string | null, headers: Record<string, string> = {}) =>
  new Request('https://site.test/api/console/agents', {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  });
const ok = (data: unknown): Answer => ({ data, error: null });

beforeEach(() => {
  world.calls.length = 0;
  world.clients.length = 0;
  world.createClientThrows = false;
  roles = { [ids.admin]: 'super_admin', [ids.user]: 'user', [ids.pro]: 'pro', [ids.host]: 'host' };
  factors = { [ids.admin]: [TOTP_OK] };

  // getClaims: a valid signature for everything except the named bad tokens. It returns the payload as the claims.
  world.getClaims = async (token) => {
    const claims = payloadOf(token);
    if (claims.name === 'expired') return { data: null, error: new AuthInvalidJwtError('"exp" claim timestamp check failed') };
    if (claims.name === 'tampered') return { data: null, error: new AuthInvalidJwtError('Invalid JWT signature') };
    return { data: { claims, header: {}, signature: new Uint8Array() }, error: null };
  };
  world.getUser = defaultGetUser;
  // PostgREST with RLS: a caller only ever sees their own profile row.
  world.profiles = async (token, col, val) => {
    const caller = ids[payloadOf(token).name as Who];
    const row = caller && col === 'id' && val === caller && roles[caller] ? [{ role: roles[caller] }] : [];
    return ok(row);
  };
});

const fns = () => world.calls.map((c: Call) => c.fn);
const failure = (r: { ok: boolean }) => r as GuardFailure;
const expectFail = (r: { ok: boolean }, status: number, code: string) => {
  expect(r.ok).toBe(false);
  expect({ status: failure(r).status, code: failure(r).code }).toEqual({ status, code });
};
const user = async (who: Who | string, extra: Record<string, unknown> = {}, mode: 'claims' | 'user' = 'claims') =>
  requireUser(reqWith(mint(who, extra)), { mode, env });
const ctxOf = async (who: Who | string, extra: Record<string, unknown> = {}, mode: 'claims' | 'user' = 'claims') => {
  const r = await user(who, extra, mode);
  if (!r.ok) throw new Error(`setup failed: ${r.status} ${r.code}`);
  return r.ctx;
};

describe('requireUser: the token', () => {
  it('no Authorization header: 401 no_token, no client built, no Supabase call', async () => {
    const r = await requireUser(reqWith(null), { mode: 'claims', env });
    expectFail(r, 401, 'no_token');
    expect(world.clients).toHaveLength(0);
    expect(world.calls).toHaveLength(0);
  });

  it('a header that is not Bearer, or has no token: 401 no_token', async () => {
    for (const authorization of ['Basic dXNlcjpwdw==', 'Bearer', 'Bearer ', 'Bearer a b', '', mint('admin')]) {
      const r = await requireUser(new Request('https://site.test/x', { headers: { authorization } }), { mode: 'claims', env });
      expectFail(r, 401, 'no_token');
    }
    expect(world.calls).toHaveLength(0);
  });

  it('the token is read only from Authorization: never from a cookie or the query string', async () => {
    const t = mint('admin');
    const viaCookie = new Request(`https://site.test/x?access_token=${t}&token=${t}`, { headers: { cookie: `sb-access-token=${t}; access_token=${t}` } });
    expectFail(await requireUser(viaCookie, { mode: 'claims', env }), 401, 'no_token');
    expect(world.calls).toHaveLength(0);
  });

  it('a malformed or oversized bearer token: 401 invalid_token without calling Supabase', async () => {
    for (const t of ['not-a-jwt', 'a.b', 'a.b.c.d', 'h.!!!.s', `h.${'a'.repeat(20000)}.s`]) {
      expectFail(await requireUser(reqWith(t), { mode: 'claims', env }), 401, 'invalid_token');
    }
    expect(world.calls).toHaveLength(0);
  });

  it('a token header that is not ES256 with a plausible kid: 401 invalid_token, no client built, no Supabase call', async () => {
    const payload = b64(claimsFor('admin'));
    const kid = KID;
    const headers = [
      b64({ alg: 'none', kid }),
      b64({ alg: 'HS256', kid }),
      b64({ alg: 'RS256', kid }),
      b64({ alg: 'EdDSA', kid }),
      b64({ alg: 'es256', kid }),
      b64({ alg: 'ES256' }), // no kid
      b64({ alg: 'ES256', kid: '' }),
      b64({ alg: 'ES256', kid: 7 }),
      b64({ alg: 'ES256', kid: 'has space' }),
      b64({ alg: 'ES256', kid: '../etc' }),
      b64({ alg: 'ES256', kid: 'k'.repeat(129) }),
      b64([]), // not a plain object
      b64('ES256'),
      Buffer.from('not json').toString('base64url'),
      'h', // valid base64url, decodes to garbage
    ];
    for (const h of headers) {
      expectFail(await requireUser(reqWith(`${h}.${payload}.s`), { mode: 'claims', env }), 401, 'invalid_token');
    }
    // A payload that is not a plain object.
    for (const p of [b64([1]), b64('x'), b64(null), Buffer.from('nope').toString('base64url')]) {
      expectFail(await requireUser(reqWith(`${header()}.${p}.s`), { mode: 'claims', env }), 401, 'invalid_token');
    }
    expect(world.clients).toHaveLength(0);
    expect(world.calls).toHaveLength(0);
  });

  it('a kid of 128 characters from the allowed set is accepted', async () => {
    const t = `${header({ kid: 'aZ09_-'.repeat(21).slice(0, 128) })}.${b64(claimsFor('admin'))}.s`;
    expect((await requireUser(reqWith(t), { mode: 'claims', env })).ok).toBe(true);
  });

  it('expired and tampered tokens: 401 invalid_token', async () => {
    expectFail(await user('expired'), 401, 'invalid_token');
    expectFail(await user('tampered'), 401, 'invalid_token');
    expectFail(await user('expired', {}, 'user'), 401, 'invalid_token');
    expectFail(await user('tampered', {}, 'user'), 401, 'invalid_token');
  });

  it('getClaims answering with no claims, or claims that are not an object: 401 invalid_token', async () => {
    for (const data of [null, {}, { claims: null }, { claims: [1] }, { claims: 'x' }]) {
      world.getClaims = async () => ({ data, error: null });
      expectFail(await user('admin'), 401, 'invalid_token');
    }
  });

  it('every request builds a new client from the publishable key and the caller\'s own token', async () => {
    const a = mint('admin');
    const b = mint('user');
    await requireUser(reqWith(a), { mode: 'claims', env });
    await requireUser(reqWith(b), { mode: 'claims', env });
    expect(world.clients).toHaveLength(2);
    for (const [i, token] of [a, b].entries()) {
      expect(world.clients[i]).toEqual({
        url: URL_,
        key: KEY,
        opts: {
          global: { headers: { Authorization: `Bearer ${token}` } },
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        },
      });
    }
  });
});

describe('requireUser: identity checks on the verified claims (each one alone must refuse)', () => {
  it('aud must be the string "authenticated"', async () => {
    for (const aud of ['other-project', 'anon', '', undefined, ['authenticated'], null]) {
      expectFail(await user('admin', { aud }), 401, 'invalid_token');
    }
  });

  it('iss must be exactly ${SUPABASE_URL}/auth/v1 (this project only)', async () => {
    for (const iss of ['https://other.supabase.test/auth/v1', `${ISS}/`, URL_, 'http://proj.supabase.test/auth/v1', '', undefined]) {
      expectFail(await user('admin', { iss }), 401, 'invalid_token');
    }
  });

  it('the role claim must be "authenticated" (not anon, service_role or missing)', async () => {
    for (const role of ['anon', 'service_role', 'supabase_admin', '', undefined]) {
      expectFail(await user('admin', { role }), 401, 'invalid_token');
    }
  });

  it('sub must be a UUID', async () => {
    for (const sub of ['admin', '1', ids.admin.slice(0, -1), `${ids.admin}1`, '', undefined, 7, `${ids.admin}; drop table`]) {
      expectFail(await user('admin', { sub }), 401, 'invalid_token');
    }
  });

  it('anonymous sessions are refused; a token without the claim is fine', async () => {
    expectFail(await user('admin', { is_anonymous: true }), 401, 'invalid_token');
    expect((await user('admin', { is_anonymous: undefined })).ok).toBe(true);
  });

  it('a token without a usable exp is refused', async () => {
    for (const exp of [undefined, 'soon', Math.floor(Date.now() / 1000) - 5]) {
      expectFail(await user('admin', { exp }), 401, 'invalid_token');
    }
  });

  it('claims mode: after the identity checks nothing else asks the Auth server', async () => {
    const r = await user('user');
    expect(r.ok).toBe(true);
    expect(fns()).toEqual(['getClaims']);
  });
});

describe('requireUser: mode "user" asks the Auth server', () => {
  it('calls getUser once with the same token and returns the user', async () => {
    const t = mint('admin');
    const r = await requireUser(reqWith(t), { mode: 'user', env });
    expect(r.ok).toBe(true);
    expect(fns()).toEqual(['getClaims', 'getUser']);
    expect(world.calls[1]).toMatchObject({ fn: 'getUser', token: t });
    if (r.ok) expect(r.ctx.user?.id).toBe(ids.admin);
  });

  it('a revoked session (Auth answers 403 or 401): 401 invalid_token, no profile read', async () => {
    for (const who of ['revoked403', 'revoked401']) {
      world.calls.length = 0;
      expectFail(await user(who, {}, 'user'), 401, 'invalid_token');
      expect(fns()).toEqual(['getClaims', 'getUser']);
    }
  });

  it('a user object that disagrees with the token is refused', async () => {
    const patched = (p: Record<string, unknown>) => async (t: string) => {
      const res = (await defaultGetUser(t)) as { data: { user: Record<string, unknown> } };
      return ok({ user: { ...res.data.user, ...p } });
    };
    for (const p of [{ id: ids.user }, { id: "x' or '1'='1" }, { aud: 'other' }, { aud: undefined }, { is_anonymous: true }]) {
      world.getUser = patched(p);
      expectFail(await user('admin', {}, 'user'), 401, 'invalid_token');
    }
    world.getUser = async () => ok({ user: null });
    expectFail(await user('admin', {}, 'user'), 401, 'invalid_token');
  });
});

describe('outages fail closed: 503 auth_unavailable, never open and never "unauthorized"', () => {
  const outages: Record<string, () => Promise<unknown>> = {
    'JWKS or network failure (retryable fetch error)': async () => ({ data: null, error: new AuthRetryableFetchError('fetch failed', 0) }),
    'Auth 500': async () => ({ data: null, error: new AuthApiError('boom', 500, 'unexpected_failure') }),
    'Auth 502': async () => ({ data: null, error: new AuthApiError('bad gateway', 502, undefined) }),
    'rate limited (429)': async () => ({ data: null, error: new AuthApiError('slow down', 429, 'over_request_rate_limit') }),
    'timeout (408)': async () => ({ data: null, error: new AuthApiError('timeout', 408, undefined) }),
    'an error with no status': async () => ({ data: null, error: new Error('network') }),
    'an error that is not an object': async () => ({ data: null, error: 'boom' }),
    'a throw (TypeError: fetch failed)': async () => {
      throw new TypeError('fetch failed');
    },
  };

  it.each(Object.entries(outages))('getClaims: %s', async (_name, answer) => {
    world.getClaims = answer;
    expectFail(await user('admin'), 503, 'auth_unavailable');
  });

  it.each(Object.entries(outages))('getUser: %s', async (_name, answer) => {
    world.getUser = answer;
    expectFail(await user('admin', {}, 'user'), 503, 'auth_unavailable');
  });
});

describe('configuration (D6 as code)', () => {
  const forbidden = ['SUPABASE', 'SECRET', 'KEY'].join('_'); // built, so no file holds the bare forbidden name
  const forbidden2 = ['SUPABASE', 'SERVICE', 'ROLE', 'KEY'].join('_');

  it('missing url or key: 500 internal, nothing built, nothing called', async () => {
    for (const bad of [{}, { SUPABASE_URL: URL_ }, { SUPABASE_PUBLISHABLE_KEY: KEY }]) {
      expectFail(await requireUser(reqWith(mint('admin')), { mode: 'claims', env: bad }), 500, 'internal');
    }
    expect(world.clients).toHaveLength(0);
  });

  it('a secret or service-role key in the environment, or a non-publishable key: refuses to run', async () => {
    const secretShape = ['sb', 'secret', 'x'].join('_');
    for (const bad of [{ ...env, [forbidden]: secretShape }, { ...env, [forbidden2]: 'x' }, { ...env, SUPABASE_SERVICE_ROLE: 'x' }, { ...env, SUPABASE_PUBLISHABLE_KEY: secretShape }, { ...env, SUPABASE_PUBLISHABLE_KEY: 'plain' }]) {
      expectFail(await requireUser(reqWith(mint('admin')), { mode: 'claims', env: bad }), 500, 'internal');
    }
    expect(world.clients).toHaveLength(0);
    expect(() => readConfig({ ...env, [forbidden]: 'x' })).toThrow(/must not be set/);
    expect(() => readConfig({ ...env, SUPABASE_PUBLISHABLE_KEY: ['sb', 'secret', 'x'].join('_') })).toThrow(/publishable/);
    expect(() => readConfig({ SUPABASE_URL: URL_ })).toThrow(/required/);
  });

  it('any variable holding an sb_secret_ value or a service_role JWT refuses to run, whatever its name; no value in the error', async () => {
    const secretValue = ['sb', 'secret', 'AbC123'].join('_');
    const serviceJwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ iss: 'supabase', role: 'service_role' })}.sig`;
    const cases: Array<[string, string]> = [
      ['SOME_RANDOM_NAME', secretValue],
      ['ANOTHER_ONE', `  ${secretValue}  `], // trimmed before the check
      ['LEGACY_KEY', serviceJwt],
    ];
    for (const [name, value] of cases) {
      const bad = { ...env, [name]: value };
      expectFail(await requireUser(reqWith(mint('admin')), { mode: 'claims', env: bad }), 500, 'internal');
      let thrown: Error | undefined;
      try {
        readConfig(bad);
      } catch (e) {
        thrown = e as Error;
      }
      expect(thrown?.message).toContain(name);
      expect(thrown?.message).not.toContain(value.trim());
      expect(thrown?.message).not.toContain(serviceJwt);
      expect(thrown?.message).not.toContain('AbC123');
    }
    expect(world.clients).toHaveLength(0);
    expect(world.calls).toHaveLength(0);
  });

  it('a JWT-shaped value that is NOT service_role (anon, garbage payload) does not block', () => {
    const anonJwt = `${b64({ alg: 'HS256' })}.${b64({ role: 'anon' })}.sig`;
    const garbage = `${b64({ alg: 'HS256' })}.!!!notjson.sig`;
    const notAnObject = `${b64({ alg: 'HS256' })}.${b64(['service_role'])}.sig`;
    expect(readConfig({ ...env, A: anonJwt, B: garbage, C: notAnObject, D: 'sb_secret', E: 'x sb_secret_y' })).toEqual({ url: URL_, key: KEY });
  });

  it('a config failure logs one fixed line with the request id and the variable name, never a value', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const secretValue = ['sb', 'secret', 'TopSecret99'].join('_');
      const req = new Request('https://site.test/api/x', {
        headers: { authorization: `Bearer ${mint('admin')}`, 'x-nf-request-id': '01ABC-def-123' },
      });
      expectFail(await requireUser(req, { mode: 'claims', env: { ...env, SOME_VAR: secretValue } }), 500, 'internal');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith('guard_config_invalid request_id=01ABC-def-123 variable=SOME_VAR');
      expect(JSON.stringify(spy.mock.calls)).not.toContain('TopSecret99');

      spy.mockClear();
      // A missing url: names the variable. A hostile request id is not echoed.
      const hostile = new Request('https://site.test/api/x', { headers: { authorization: `Bearer ${mint('admin')}`, 'x-nf-request-id': 'a b; INJECTED=1' } });
      expectFail(await requireUser(hostile, { mode: 'claims', env: { SUPABASE_PUBLISHABLE_KEY: KEY } }), 500, 'internal');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith('guard_config_invalid request_id=none variable=SUPABASE_URL');
    } finally {
      spy.mockRestore();
    }
  });

  it('a healthy config logs nothing', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await requireUser(reqWith(mint('admin')), { mode: 'claims', env })).ok).toBe(true);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('an empty secret-key variable is not "set"; a trailing slash on the URL still matches iss', async () => {
    expect(readConfig({ ...env, [forbidden]: '' })).toEqual({ url: URL_, key: KEY });
    expect((await requireUser(reqWith(mint('admin')), { mode: 'claims', env: { ...env, SUPABASE_URL: `${URL_}/` } })).ok).toBe(true);
    expect(world.clients[0]?.url).toBe(URL_);
  });

  it('reads process.env by default', async () => {
    vi.stubEnv('SUPABASE_URL', URL_);
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', KEY);
    try {
      expect((await requireUser(reqWith(mint('user')), { mode: 'claims' })).ok).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a client that cannot be built: 500 internal', async () => {
    world.createClientThrows = true;
    expectFail(await user('admin'), 500, 'internal');
  });
});

describe('requireRole: the role is read fresh under RLS', () => {
  it('reads public.profiles as the caller, by the verified sub, with the caller\'s token', async () => {
    const t = mint('pro');
    const r = await requireUser(reqWith(t), { mode: 'claims', env });
    if (!r.ok) throw new Error('setup');
    const res = await requireRole(r.ctx, 'pro');
    expect(res.ok).toBe(true);
    expect(world.calls.at(-1)).toEqual({ fn: 'profiles', token: t, args: ['profiles', 'role', 'id', ids.pro] });
    if (res.ok) expect(res.caller).toMatchObject({ role: 'pro', userId: ids.pro, aal: 'aal1', sessionId: SESSION });
  });

  it('each role is allowed for itself and refused for the others', async () => {
    for (const who of ['user', 'pro', 'host'] as const) {
      const ctx = await ctxOf(who);
      expect((await requireRole(ctx, who)).ok).toBe(true);
      for (const other of ['user', 'pro', 'host', 'super_admin'] as const) {
        if (other !== who) expectFail(await requireRole(ctx, other), 403, 'forbidden');
      }
    }
  });

  it('no profile row: 403 forbidden (fail closed)', async () => {
    delete roles[ids.user];
    expectFail(await requireRole(await ctxOf('user'), 'user'), 403, 'forbidden');
  });

  it('a role value outside the known set: 403 forbidden', async () => {
    roles[ids.user] = 'owner';
    expectFail(await requireRole(await ctxOf('user'), 'user'), 403, 'forbidden');
  });

  it('a failed profile query is 503, never "no role" (403) and never allowed', async () => {
    const answers: Record<string, () => Promise<unknown>> = {
      'an error object': async () => ({ data: null, error: { code: '42501', message: 'permission denied' } }),
      'an error with data too': async () => ({ data: [{ role: 'super_admin' }], error: { message: 'x' } }),
      'data is not a list': async () => ok({ role: 'user' }),
      'data is null': async () => ok(null),
      'more than one row': async () => ok([{ role: 'user' }, { role: 'super_admin' }]),
      'a row without a role': async () => ok([{}]),
      'a role that is not a string': async () => ok([{ role: null }]),
      'a row that is not an object': async () => ok(['super_admin']),
      'the request throws': async () => {
        throw new Error('network');
      },
    };
    for (const [name, answer] of Object.entries(answers)) {
      world.profiles = answer as typeof world.profiles;
      const res = await requireRole(await ctxOf('admin', {}, 'user'), ['user', 'super_admin']);
      expect(res.ok, name).toBe(false);
      expect({ status: failure(res).status, code: failure(res).code }, name).toEqual({ status: 503, code: 'auth_unavailable' });
    }
  });

  it('the role is read again on every request: a demotion or promotion takes effect at once', async () => {
    const ctx = await ctxOf('user');
    expect((await requireRole(ctx, 'user')).ok).toBe(true);
    roles[ids.user] = 'host';
    expectFail(await requireRole(ctx, 'user'), 403, 'forbidden');
    expect((await requireRole(ctx, 'host')).ok).toBe(true);
    const profileReads = world.calls.filter((c: Call) => c.fn === 'profiles').length;
    expect(profileReads).toBe(3);
  });

  it('a demoted super_admin whose old token is still aal2 gets forbidden on the next request', async () => {
    const ctx = await ctxOf('admin', {}, 'user');
    expect((await requireRole(ctx, 'super_admin')).ok).toBe(true);
    roles[ids.admin] = 'user';
    expectFail(await requireRole(ctx, 'super_admin'), 403, 'forbidden');
  });

  it('metadata and claims never grant a role: user_metadata, app_metadata and a role claim all say super_admin', async () => {
    const t = mint('user', { user_metadata: { role: 'super_admin' }, app_metadata: { role: 'super_admin' }, user_role: 'super_admin', aal: 'aal2', amr: AMR_TOTP });
    const r = await requireUser(reqWith(t), { mode: 'user', env });
    if (!r.ok) throw new Error('setup');
    expectFail(await requireRole(r.ctx, 'super_admin'), 403, 'forbidden');
  });

  it('a list of roles: any one of them passes', async () => {
    expect((await requireRole(await ctxOf('pro'), ['pro', 'host'])).ok).toBe(true);
    expect((await requireRole(await ctxOf('host'), ['pro', 'host'])).ok).toBe(true);
    expectFail(await requireRole(await ctxOf('user'), ['pro', 'host']), 403, 'forbidden');
  });

  it('two users in a row in one process: no state leaks between requests', async () => {
    const sequence = (['admin', 'user', 'user', 'admin', 'pro'] as const).map((who) => ({ who, token: mint(who) }));
    const seen: string[] = [];
    for (const { who, token } of sequence) {
      const res = await guard(reqWith(token), { role: who === 'admin' ? 'super_admin' : who, env });
      expect(res.ok, who).toBe(true);
      if (res.ok) seen.push(res.caller.userId);
    }
    expect(seen).toEqual([ids.admin, ids.user, ids.user, ids.admin, ids.pro]);
    // One new client per request, each carrying only its own caller's token.
    expect(world.clients).toHaveLength(5);
    expect(world.clients.map((c: { opts: unknown }) => (c.opts as { global: { headers: { Authorization: string } } }).global.headers.Authorization)).toEqual(
      sequence.map(({ token }) => `Bearer ${token}`),
    );
    // Every Supabase call used the token of the request it belonged to.
    expect(new Set(world.calls.map((c: Call) => c.token))).toEqual(new Set(sequence.map(({ token }) => token)));
  });
});

describe('requireRole: super_admin needs TOTP (D10.3)', () => {
  const mfaRequired = async (ctx: GuardContext, why: string) => {
    const res = await requireRole(ctx, 'super_admin');
    expect(res.ok, why).toBe(false);
    expect({ status: failure(res).status, code: failure(res).code }, why).toEqual({ status: 403, code: 'mfa_required' });
    expect((res as { caller?: unknown }).caller, why).toBeUndefined();
  };

  it('aal2 + totp in amr + a verified TOTP factor: allowed, with the session id and aal for the console cookie', async () => {
    const res = await requireRole(await ctxOf('admin', {}, 'user'), 'super_admin');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.caller).toMatchObject({ role: 'super_admin', userId: ids.admin, aal: 'aal2', sessionId: SESSION, email: 'admin@example.test' });
  });

  it('aal1: 403 mfa_required (the role check passed first, so the profile was read)', async () => {
    const ctx = await ctxOf('admin', { aal: 'aal1' }, 'user');
    world.calls.length = 0;
    await mfaRequired(ctx, 'aal1');
    expect(fns()).toEqual(['profiles']);
  });

  it('a token with no aal claim counts as aal1', async () => {
    await mfaRequired(await ctxOf('admin', { aal: undefined }, 'user'), 'missing');
  });

  it('only the exact string "aal2" passes', async () => {
    for (const aal of ['aal3', 'AAL2', 'aal 2', '', 'aal2 ', 2, true, null, ['aal2'], { level: 'aal2' }]) {
      await mfaRequired(await ctxOf('admin', { aal }, 'user'), JSON.stringify(aal));
    }
    expect(aalOf({ aal: 'aal2' })).toBe('aal2');
    expect(aalOf({ aal: 'aal1' })).toBe('aal1');
    expect(aalOf({})).toBe('aal1');
    expect(aalOf(null)).toBe('aal1');
  });

  it('aal2 but no totp in amr: 403 mfa_required, even with a verified factor on the user', async () => {
    const cases: Record<string, unknown> = {
      'amr missing': undefined,
      'amr empty': [],
      'password only': AMR_PASSWORD,
      'oauth only': [{ method: 'oauth', timestamp: 1 }],
      'a recovery-code method': [{ method: 'mfa/recovery_code', timestamp: 1 }],
      'plain string, not { method }': ['totp'],
      'method in another case': [{ method: 'TOTP', timestamp: 1 }],
      'amr is an object, not a list': { method: 'totp' },
      'entries that are not objects': [null, 7, 'totp'],
    };
    for (const [name, amr] of Object.entries(cases)) await mfaRequired(await ctxOf('admin', { aal: 'aal2', amr }, 'user'), name);
    // totp anywhere in the list is enough
    const res = await requireRole(await ctxOf('admin', { amr: [{ method: 'password' }, { method: 'totp' }] }, 'user'), 'super_admin');
    expect(res.ok).toBe(true);
    expect(amrHasTotp({ amr: AMR_TOTP })).toBe(true);
    expect(amrHasTotp({ amr: AMR_PASSWORD })).toBe(false);
    expect(amrHasTotp({})).toBe(false);
    expect(amrHasTotp(null)).toBe(false);
  });

  it('aal2 and totp in amr but no verified TOTP factor on the user: 403 mfa_required', async () => {
    const cases: Record<string, unknown> = {
      'factors is an empty list': [],
      'factors is absent (Auth omits it when empty)': undefined,
      'factors is null': null,
      'factors is not a list': 'totp',
      'a TOTP factor never verified': [{ ...TOTP_OK, status: 'unverified' }],
      'a verified phone factor': [{ ...TOTP_OK, factor_type: 'phone' }],
      'a verified webauthn factor': [{ ...TOTP_OK, factor_type: 'webauthn' }],
      'a verified recovery-code factor (born verified)': [{ ...TOTP_OK, factor_type: 'recovery_code' }],
      'entries that are not objects': [null, 'totp', 7],
    };
    for (const [name, f] of Object.entries(cases)) {
      factors[ids.admin] = f;
      await mfaRequired(await ctxOf('admin', {}, 'user'), name);
    }
    factors[ids.admin] = [{ ...TOTP_OK, status: 'unverified' }, { ...TOTP_OK, factor_type: 'phone' }, TOTP_OK];
    expect((await requireRole(await ctxOf('admin', {}, 'user'), 'super_admin')).ok).toBe(true);
    expect(hasVerifiedTotp({ factors: [TOTP_OK] })).toBe(true);
    expect(hasVerifiedTotp({})).toBe(false);
    expect(hasVerifiedTotp(null)).toBe(false);
  });

  it('all three are required: a verified factor with an aal1 token fails; aal2 with no factor fails', async () => {
    await mfaRequired(await ctxOf('admin', { aal: 'aal1' }, 'user'), 'aal1 with a factor');
    factors[ids.admin] = [];
    await mfaRequired(await ctxOf('admin', {}, 'user'), 'aal2 without a factor');
  });

  it('a non-admin gets forbidden, never mfa_required, whatever their aal, amr or factors', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['user', {}],
      ['user', { aal: 'aal2', amr: AMR_TOTP }],
      ['user', { aal: undefined, amr: undefined }],
      ['pro', {}],
      ['host', { aal: 'aal2' }],
    ];
    for (const [who, extra] of cases) {
      const res = await requireRole(await ctxOf(who, extra, 'user'), 'super_admin');
      expectFail(res, 403, 'forbidden');
    }
    delete roles[ids.user]; // no profile row at all
    expectFail(await requireRole(await ctxOf('user', {}, 'user'), 'super_admin'), 403, 'forbidden');
  });

  it('a demoted admin whose token is still aal1 gets forbidden, not mfa_required', async () => {
    roles[ids.admin] = 'user';
    factors[ids.admin] = [];
    expectFail(await requireRole(await ctxOf('admin', { aal: 'aal1' }, 'user'), 'super_admin'), 403, 'forbidden');
  });

  it('checked on every request: an unenroll takes effect on the next call, with no cache', async () => {
    const t = mint('admin');
    const call = async () => {
      const r = await requireUser(reqWith(t), { mode: 'user', env });
      if (!r.ok) throw new Error('setup');
      return requireRole(r.ctx, 'super_admin');
    };
    expect((await call()).ok).toBe(true);
    factors[ids.admin] = []; // the lead removed the factor in the SQL editor
    expectFail(await call(), 403, 'mfa_required');
    factors[ids.admin] = [TOTP_OK];
    expect((await call()).ok).toBe(true);
  });

  it('a token with no usable session_id cannot be a super_admin session: 401 invalid_token', async () => {
    for (const session_id of [undefined, '', 'abc', 7, null, `${SESSION}; drop`]) {
      expectFail(await requireRole(await ctxOf('admin', { session_id }, 'user'), 'super_admin'), 401, 'invalid_token');
    }
  });

  it('a list of roles: a super_admin among them still needs TOTP; another role does not', async () => {
    expect((await requireRole(await ctxOf('pro'), ['pro', 'super_admin'])).ok).toBe(true);
    expect(world.calls.some((c: Call) => c.fn === 'getUser')).toBe(false);
    await mfaRequired(await ctxOf('admin', { aal: 'aal1' }, 'user'), 'super_admin among others');
    expect((await requireRole(await ctxOf('admin', {}, 'user'), ['pro', 'super_admin'])).ok).toBe(true);
  });

  describe('a context verified in claims mode: requireRole asks Auth itself for the factors', () => {
    it('allowed when the factor is there; getUser is called once', async () => {
      const ctx = await ctxOf('admin', {}, 'claims');
      world.calls.length = 0;
      const res = await requireRole(ctx, 'super_admin');
      expect(res.ok).toBe(true);
      expect(fns()).toEqual(['profiles', 'getUser']);
      if (res.ok) expect(res.caller.user?.id).toBe(ids.admin);
    });

    it('no verified factor: mfa_required', async () => {
      factors[ids.admin] = [];
      await mfaRequired(await ctxOf('admin', {}, 'claims'), 'claims mode, no factor');
    });

    it('a revoked session or an Auth outage at this step: 401 or 503, never allowed', async () => {
      const ctx = await ctxOf('admin', {}, 'claims');
      world.getUser = async () => ({ data: { user: null }, error: new AuthApiError('gone', 403, 'session_not_found') });
      expectFail(await requireRole(ctx, 'super_admin'), 401, 'invalid_token');
      world.getUser = async () => {
        throw new TypeError('fetch failed');
      };
      expectFail(await requireRole(ctx, 'super_admin'), 503, 'auth_unavailable');
    });

    it('a non-admin never triggers the getUser call (no extra hint, no extra Auth traffic)', async () => {
      const ctx = await ctxOf('user', { aal: 'aal2', amr: AMR_TOTP }, 'claims');
      world.calls.length = 0;
      expectFail(await requireRole(ctx, 'super_admin'), 403, 'forbidden');
      expect(fns()).toEqual(['profiles']);
    });
  });
});

describe('guard(): requireUser then requireRole', () => {
  it('a super_admin route always asks Auth (mode user), even if claims is requested', async () => {
    const res = await guard(reqWith(mint('admin')), { role: 'super_admin', mode: 'claims', env });
    expect(res.ok).toBe(true);
    expect(fns()).toEqual(['getClaims', 'getUser', 'profiles']);
  });

  it('an ordinary route uses claims only: the Auth server is not called', async () => {
    const res = await guard(reqWith(mint('pro')), { role: 'pro', env });
    expect(res.ok).toBe(true);
    expect(fns()).toEqual(['getClaims', 'profiles']);
  });

  it('stops at the first failure and returns its code', async () => {
    expectFail(await guard(reqWith(null), { role: 'user', env }), 401, 'no_token');
    expectFail(await guard(reqWith(mint('expired')), { role: 'user', env }), 401, 'invalid_token');
    expectFail(await guard(reqWith(mint('user')), { role: 'pro', env }), 403, 'forbidden');
    expectFail(await guard(reqWith(mint('admin', { aal: 'aal1' })), { role: 'super_admin', env }), 403, 'mfa_required');
    expect(world.calls.filter((c: Call) => c.fn === 'profiles' && c.token === mint('expired'))).toHaveLength(0);
  });

  it('every Supabase call uses only the caller\'s own token', async () => {
    const t = mint('admin');
    await guard(reqWith(t), { role: 'super_admin', env });
    expect(world.calls.map((c: Call) => c.token)).toEqual([t, t, t]);
  });
});
