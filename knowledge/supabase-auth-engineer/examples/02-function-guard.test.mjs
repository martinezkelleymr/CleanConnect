// Tests 02-function-guard.mjs against a mocked fetch: no network, no Supabase.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ADMIN = { id: '11111111-1111-1111-1111-111111111111', email: 'lead@example.test' };
const USER = { id: '22222222-2222-2222-2222-222222222222', email: 'host@example.test' };
// A syntactically valid JWT-shaped string; the mock decides what each one means.
const jwt = (name) => `h.${name}.s`;
const TOKENS = { admin: jwt('admin'), user: jwt('user'), expired: jwt('expired'), tampered: jwt('tampered') };

const PUBLISHABLE = 'sb_publishable_test';
const env = { SUPABASE_URL: 'https://proj.supabase.test', SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE };
const roles = { [ADMIN.id]: 'super_admin', [USER.id]: 'user' }; // the profiles table
let calls = [];

// Mimics GoTrue's GET /auth/v1/user and PostgREST with RLS: a caller only ever sees their own profile row.
const mockFetch = async (input, init) => {
  const url = new URL(input);
  const headers = init.headers;
  calls.push({ path: url.pathname, apikey: headers.apikey, authorization: headers.authorization });
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const tokenName = headers.authorization.split('.')[1];
  if (url.pathname === '/auth/v1/user') {
    if (tokenName === 'expired') return json(401, { msg: 'token is expired', code: 'bad_jwt' });
    if (tokenName === 'tampered') return json(403, { msg: 'invalid JWT', code: 'bad_jwt' });
    // app_metadata/user_metadata claim super_admin for the ordinary user: the guard must ignore it.
    if (tokenName === 'user') return json(200, { ...USER, app_metadata: { role: 'super_admin' }, user_metadata: { role: 'super_admin' } });
    if (tokenName === 'admin') return json(200, ADMIN);
  }
  if (url.pathname === '/rest/v1/profiles') {
    const caller = tokenName === 'admin' ? ADMIN : tokenName === 'user' ? USER : null;
    const wanted = url.searchParams.get('id')?.replace('eq.', '');
    return json(200, caller && caller.id === wanted && roles[wanted] ? [{ role: roles[wanted] }] : []);
  }
  return json(404, {});
};

const { requireSuperAdmin, withSuperAdmin, readConfig } = await import('./02-function-guard.mjs');
const request = (token) =>
  new Request('https://site.test/api/console/agents', { headers: token ? { authorization: `Bearer ${token}` } : {} });
const guard = (token, overrides = {}) => requireSuperAdmin(request(token), { env, fetch: mockFetch, ...overrides });

test('missing token -> 401, and Supabase is never called', async () => {
  calls = [];
  const res = await guard(null);
  assert.equal(res.ok, false);
  assert.equal(res.response.status, 401);
  assert.equal(calls.length, 0);
});

test('malformed token -> 401 without calling Supabase', async () => {
  calls = [];
  assert.equal((await guard('not-a-jwt')).response.status, 401);
  assert.equal(calls.length, 0);
});

test('expired token -> 401', async () => assert.equal((await guard(TOKENS.expired)).response.status, 401));
test('tampered token (Auth answers 403 bad_jwt) -> 401', async () => assert.equal((await guard(TOKENS.tampered)).response.status, 401));

test('user who is not super_admin -> 403, even if the token metadata claims super_admin', async () => {
  const res = await guard(TOKENS.user);
  assert.equal(res.ok, false);
  assert.equal(res.response.status, 403);
});

test('super_admin -> allowed, with id and role from the database', async () => {
  const res = await guard(TOKENS.admin);
  assert.equal(res.ok, true);
  assert.equal(res.role, 'super_admin');
  assert.equal(res.user.id, ADMIN.id);
});

test('the role is read fresh on every request: a demotion takes effect at once', async () => {
  assert.equal((await guard(TOKENS.admin)).ok, true);
  roles[ADMIN.id] = 'user';
  assert.equal((await guard(TOKENS.admin)).response.status, 403);
  roles[ADMIN.id] = 'super_admin';
});

test('user without a profile row -> 403', async () => {
  delete roles[USER.id];
  assert.equal((await guard(TOKENS.user)).response.status, 403);
  roles[USER.id] = 'user';
});

test('Auth server outage fails closed (503), never open', async () => {
  const down = async () => { throw new Error('network'); };
  assert.equal((await guard(TOKENS.admin, { fetch: down })).response.status, 503);
  const erroring = async () => new Response('{}', { status: 500 });
  assert.equal((await guard(TOKENS.admin, { fetch: erroring })).response.status, 503);
});

test('every Supabase call uses only the publishable key plus the caller\'s own Bearer token', async () => {
  calls = [];
  await guard(TOKENS.admin);
  assert.deepEqual(calls.map((c) => c.path), ['/auth/v1/user', '/rest/v1/profiles']);
  for (const c of calls) {
    assert.equal(c.apikey, PUBLISHABLE);
    assert.equal(c.authorization, `Bearer ${TOKENS.admin}`);
  }
});

test('D6: refuses to start with a secret or service-role key, or a non-publishable key', () => {
  assert.throws(() => readConfig({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_x' }), /SUPABASE_SECRET_KEY/);
  assert.throws(() => readConfig({ ...env, SUPABASE_SERVICE_ROLE_KEY: 'x' }), /SUPABASE_SERVICE_ROLE_KEY/);
  assert.throws(() => readConfig({ ...env, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_x' }), /publishable/);
  assert.throws(() => readConfig({ SUPABASE_URL: env.SUPABASE_URL }), /required/);
});

test('withSuperAdmin runs the handler only after the guard passes', async () => {
  let ran = 0;
  const handler = withSuperAdmin(async (_req, { user }) => { ran++; return Response.json({ id: user.id }); }, { env, fetch: mockFetch });
  assert.equal((await handler(request(TOKENS.user), {})).status, 403);
  assert.equal(ran, 0);
  const ok = await handler(request(TOKENS.admin), {});
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { id: ADMIN.id });
  assert.equal(ran, 1);
});
