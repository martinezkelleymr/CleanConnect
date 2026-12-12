// Tests 02-function-guard.mjs against a mocked fetch: no network, no Supabase.
// Decision D14 (2026-12-12): the default guard needs only aal1; the D10.3 TOTP tests run with { requireTotp: true } and guard the restore path.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ADMIN = { id: '11111111-1111-1111-1111-111111111111', email: 'lead@example.test' };
const USER = { id: '22222222-2222-2222-2222-222222222222', email: 'host@example.test' };
const PUBLISHABLE = 'sb_publishable_test';
const env = { SUPABASE_URL: 'https://proj.supabase.test', SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE };
const ISS = `${env.SUPABASE_URL}/auth/v1`;
const SESSION = '33333333-3333-3333-3333-333333333333';
// amr: authentication methods, most recent first. A TOTP session (aal2) lists totp, then the password sign-in it followed.
const AMR_PASSWORD = [{ method: 'password', timestamp: 1796774000 }];
const AMR_TOTP = [{ method: 'totp', timestamp: 1796774100 }, { method: 'password', timestamp: 1796774000 }];
const TOTP_OK = { id: '44444444-4444-4444-4444-444444444444', friendly_name: 'phone', factor_type: 'totp', status: 'verified' };

// A JWT-shaped token with a real, readable payload. The mock below plays the Auth server: it decides what each
// one means, so a token minted with odd claims still counts as "signature valid" unless the mock says otherwise.
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
// Both default tokens are plain sign-ins (aal1, D14); ADMIN_TOTP below is the aal2 session used by the restore-path tests.
// `aal: undefined` in `extra` removes the claim (JSON drops undefined), which is how a token with no aal claim is built.
const claimsFor = (who, extra = {}) =>
  ({ name: who, sub: ({ admin: ADMIN, user: USER }[who] ?? ADMIN).id, aud: 'authenticated', role: 'authenticated', iss: ISS, is_anonymous: false,
    session_id: SESSION, aal: 'aal1', amr: AMR_PASSWORD, ...extra });
const mint = (who, extra = {}) => `h.${b64(claimsFor(who, extra))}.s`;
const TOKENS = { admin: mint('admin'), user: mint('user') };
const ADMIN_TOTP = mint('admin', { aal: 'aal2', amr: AMR_TOTP });
const payloadOf = (authorization) => JSON.parse(Buffer.from(authorization.split('.')[1], 'base64url').toString('utf8'));

const roles = { [ADMIN.id]: 'super_admin', [USER.id]: 'user' }; // the profiles table
const factors = { [ADMIN.id]: [], [USER.id]: [] };              // user.factors as GET /auth/v1/user returns it (D14: the admin needs none)
let calls = [];

// Mimics GoTrue's GET /auth/v1/user and PostgREST with RLS: a caller only ever sees their own profile row.
const mockFetch = async (input, init) => {
  const url = new URL(input);
  const headers = init.headers;
  calls.push({ path: url.pathname, apikey: headers.apikey, authorization: headers.authorization });
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const claims = payloadOf(headers.authorization);
  const who = claims.name;
  if (url.pathname === '/auth/v1/user') {
    if (who === 'expired') return json(401, { msg: 'token is expired', code: 'bad_jwt' });
    if (who === 'tampered') return json(403, { msg: 'invalid JWT', code: 'bad_jwt' });
    // A valid signature, but the session was ended (sign-out everywhere, user deleted): Auth answers 403 session_not_found
    // (or 401 on some versions). Either way the guard must answer 401.
    if (who === 'revoked403') return json(403, { code: 'session_not_found', msg: 'Session from session_id claim in JWT does not exist' });
    if (who === 'revoked401') return json(401, { code: 'session_not_found', msg: 'session not found' });
    const base = { aud: 'authenticated', role: 'authenticated', is_anonymous: false };
    // app_metadata/user_metadata claim super_admin for the ordinary user: the guard must ignore it.
    if (who === 'user') return json(200, { ...USER, ...base, factors: factors[USER.id], app_metadata: { role: 'super_admin' }, user_metadata: { role: 'super_admin' } });
    if (who === 'admin') return json(200, { ...ADMIN, ...base, factors: factors[ADMIN.id] });
  }
  if (url.pathname === '/rest/v1/profiles') {
    const caller = who === 'admin' ? ADMIN : who === 'user' ? USER : null;
    const wanted = url.searchParams.get('id')?.replace('eq.', '');
    return json(200, caller && caller.id === wanted && roles[wanted] ? [{ role: roles[wanted] }] : []);
  }
  return json(404, {});
};

// Wrap the mock: change what one endpoint answers.
const patchAuthUser = (patch) => async (input, init) => {
  const res = await mockFetch(input, init);
  if (new URL(input).pathname !== '/auth/v1/user' || !res.ok) return res;
  return Response.json({ ...(await res.json()), ...patch });
};
const profilesAnswer = (answer) => async (input, init) =>
  new URL(input).pathname === '/rest/v1/profiles' ? answer() : mockFetch(input, init);

const { requireSuperAdmin, withSuperAdmin, readConfig, decodeClaims, aalOf, amrHasTotp, hasVerifiedTotp } = await import('./02-function-guard.mjs');
const request = (token) =>
  new Request('https://site.test/api/console/agents', { headers: token ? { authorization: `Bearer ${token}` } : {} });
const guard = (token, overrides = {}) => requireSuperAdmin(request(token), { env, fetch: mockFetch, ...overrides });
const paths = () => calls.map((c) => c.path);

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

test('expired token -> 401', async () => assert.equal((await guard(mint('expired'))).response.status, 401));
test('tampered token (Auth answers 403 bad_jwt) -> 401', async () => assert.equal((await guard(mint('tampered'))).response.status, 401));

test('revoked session: a token with a valid signature but a dead session -> 401 (Auth answers 403 or 401), no profile lookup', async () => {
  for (const who of ['revoked403', 'revoked401']) {
    calls = [];
    const res = await guard(mint(who));
    assert.equal(res.ok, false, who);
    assert.equal(res.response.status, 401, who);
    assert.deepEqual(paths(), ['/auth/v1/user'], who);
  }
});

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
  // The console cookie is bound to sub and the Auth session (D14: no aal), so the guard hands the session id back.
  assert.equal(res.session_id, SESSION);
  assert.equal('aal' in res, false);
});

test('SUPABASE_URL with a trailing slash still matches iss', async () => {
  const res = await guard(TOKENS.admin, { env: { ...env, SUPABASE_URL: `${env.SUPABASE_URL}/` } });
  assert.equal(res.ok, true);
});

test('the role is read fresh on every request: a demotion takes effect at once', async () => {
  assert.equal((await guard(TOKENS.admin)).ok, true);
  roles[ADMIN.id] = 'user';
  assert.equal((await guard(TOKENS.admin)).response.status, 403);
  roles[ADMIN.id] = 'super_admin';
});

test('two different users in a row in one process: no caching, no leak between requests', async () => {
  calls = [];
  const sequence = [['admin', true], ['user', false], ['user', false], ['admin', true], ['user', false]];
  for (const [who, allowed] of sequence) {
    const res = await guard(TOKENS[who]);
    assert.equal(res.ok, allowed, who);
    if (allowed) assert.equal(res.user.id, ADMIN.id); else assert.equal(res.response.status, 403);
  }
  // Every request asked Auth and read the profile again with its own token.
  assert.equal(calls.length, sequence.length * 2);
  assert.deepEqual(calls.map((c) => c.authorization),
    sequence.flatMap(([who]) => [`Bearer ${TOKENS[who]}`, `Bearer ${TOKENS[who]}`]));
  // The handler wrapper must not remember the previous user either.
  const seen = [];
  const handler = withSuperAdmin(async (_req, { user }) => { seen.push(user.id); return Response.json({}); }, { env, fetch: mockFetch });
  roles[USER.id] = 'super_admin';
  factors[USER.id] = [TOTP_OK];
  const userAtAal2 = mint('user', { aal: 'aal2', amr: AMR_TOTP });
  await handler(request(TOKENS.admin), {});
  await handler(request(userAtAal2), {});
  roles[USER.id] = 'user';
  factors[USER.id] = [];
  assert.deepEqual(seen, [ADMIN.id, USER.id]);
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
  const limited = async () => Response.json({ code: 'over_request_rate_limit' }, { status: 429 });   // rate limited: not a pass, not a 401
  assert.equal((await guard(TOKENS.admin, { fetch: limited })).response.status, 503);
  const notJson = async () => new Response('<html>bad gateway</html>', { status: 200 });
  assert.equal((await guard(TOKENS.admin, { fetch: notJson })).response.status, 503);
});

test('a failed profile query is 503, never "no role" (403) and never allowed', async () => {
  const failures = {
    'HTTP 500': () => new Response('{"message":"boom"}', { status: 500 }),
    'HTTP 401 (JWT rejected by PostgREST)': () => Response.json({ code: 'PGRST301' }, { status: 401 }),
    'HTTP 403': () => Response.json({ code: '42501' }, { status: 403 }),
    'HTTP 406': () => Response.json({ code: 'PGRST116' }, { status: 406 }),
    '200 with an error object instead of rows': () => Response.json({ message: 'error' }),
    '200 with a body that is not JSON': () => new Response('oops', { status: 200 }),
    'more than one row': () => Response.json([{ role: 'user' }, { role: 'super_admin' }]),
    'a row without a role': () => Response.json([{}]),
    'a role that is not a string': () => Response.json([{ role: null }]),
    'the request throws': () => { throw new Error('network'); },
  };
  for (const [name, answer] of Object.entries(failures)) {
    const res = await guard(TOKENS.admin, { fetch: profilesAnswer(answer) });
    assert.equal(res.ok, false, name);
    assert.equal(res.response.status, 503, name);
    assert.equal(res.role, undefined, name);
  }
});

// Identity checks: each of these is a token the Auth server accepted (signature valid) that must still be refused.
// The profile table says super_admin for them, so only the identity check can be what stops them.
test('aud must be "authenticated" (token claim and user object)', async () => {
  for (const aud of ['other-project', 'anon', '', undefined, ['authenticated']]) {
    calls = [];
    const res = await guard(mint('admin', { aud }));
    assert.equal(res.response.status, 401, JSON.stringify(aud));
    assert.deepEqual(paths(), ['/auth/v1/user']);
  }
  assert.equal((await guard(TOKENS.admin, { fetch: patchAuthUser({ aud: 'other' }) })).response.status, 401);
  assert.equal((await guard(TOKENS.admin, { fetch: patchAuthUser({ aud: undefined }) })).response.status, 401);
});

test('iss must be exactly ${SUPABASE_URL}/auth/v1', async () => {
  for (const iss of ['https://other.supabase.test/auth/v1', `${env.SUPABASE_URL}/auth/v1/`, `${env.SUPABASE_URL}`,
    'http://proj.supabase.test/auth/v1', '', undefined]) {
    assert.equal((await guard(mint('admin', { iss }))).response.status, 401, String(iss));
  }
});

test('role claim must be "authenticated" (not anon, service_role or missing)', async () => {
  for (const role of ['anon', 'service_role', 'supabase_admin', '', undefined]) {
    assert.equal((await guard(mint('admin', { role }))).response.status, 401, String(role));
  }
});

test('sub must be a UUID and must match the user Auth returned', async () => {
  for (const sub of ['admin', '1', '11111111-1111-1111-1111-11111111111', '11111111-1111-1111-1111-1111111111111', '', undefined, 7,
    '11111111-1111-1111-1111-111111111111; drop table', USER.id]) {
    assert.equal((await guard(mint('admin', { sub }))).response.status, 401, String(sub));
  }
  // A user id from Auth that is not a UUID is refused too (and never put in the profile URL).
  calls = [];
  assert.equal((await guard(TOKENS.admin, { fetch: patchAuthUser({ id: "x' or '1'='1" }) })).response.status, 401);
  assert.deepEqual(paths(), ['/auth/v1/user']);
});

test('anonymous sessions are refused, whatever the profile table says', async () => {
  // is_anonymous in the token claims...
  assert.equal((await guard(mint('admin', { is_anonymous: true }))).response.status, 401);
  // ...and in the user object from Auth.
  assert.equal((await guard(TOKENS.admin, { fetch: patchAuthUser({ is_anonymous: true }) })).response.status, 401);
  // A token without the claim at all (older tokens) is fine as long as the user is not anonymous.
  assert.equal((await guard(mint('admin', { is_anonymous: undefined }))).ok, true);
});

test('a token whose payload cannot be read is refused', async () => {
  for (const token of ['h.!!!.s', `h.${Buffer.from('[1]').toString('base64url')}.s`, `h.${Buffer.from('null').toString('base64url')}.s`]) {
    assert.equal(decodeClaims(token), null, token);
  }
  // A payload that is not JSON cannot reach the mock's decoder, so check the guard with a fetch that accepts anything.
  const acceptAll = async () => Response.json({ ...ADMIN, aud: 'authenticated', role: 'authenticated', is_anonymous: false });
  assert.equal((await guard('h.!!!.s', { fetch: acceptAll })).response.status, 401);
});

test('every Supabase call uses only the publishable key plus the caller\'s own Bearer token', async () => {
  calls = [];
  await guard(TOKENS.admin);
  assert.deepEqual(paths(), ['/auth/v1/user', '/rest/v1/profiles']);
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

// ---- D14: a super_admin route needs only the sign-in (aal1 is enough) and the fresh role; aal, amr and factors are not read ----

const mfaRequired = async (res, why) => {
  assert.equal(res.ok, false, why);
  assert.equal(res.response.status, 403, why);
  assert.deepEqual(await res.response.json(), { error: 'mfa_required' }, why);
  assert.equal(res.role, undefined, why);
};

test('D14: a super_admin at aal1 with no factor is allowed, and only Auth and the profile are asked', async () => {
  calls = [];
  const res = await guard(TOKENS.admin);                      // aal1, password only, no factors
  assert.equal(res.ok, true);
  assert.deepEqual(paths(), ['/auth/v1/user', '/rest/v1/profiles']);
});

test('D14: aal, amr and factors are not checked: any value, or none, is allowed for a super_admin', async () => {
  for (const aal of ['aal1', 'aal2', 'aal3', '', 2, null, undefined]) {
    assert.equal((await guard(mint('admin', { aal }))).ok, true, `aal ${JSON.stringify(aal)}`);
  }
  for (const amr of [undefined, [], AMR_PASSWORD, AMR_TOTP, 'totp', { method: 'totp' }]) {
    assert.equal((await guard(mint('admin', { amr }))).ok, true, `amr ${JSON.stringify(amr)}`);
  }
  for (const factors of [undefined, null, [], 'totp', [{ ...TOTP_OK, status: 'unverified' }], [TOTP_OK]]) {
    assert.equal((await guard(TOKENS.admin, { fetch: patchAuthUser({ factors }) })).ok, true, `factors ${JSON.stringify(factors)}`);
  }
  assert.equal((await guard(ADMIN_TOTP, { fetch: patchAuthUser({ factors: [TOTP_OK] }) })).ok, true, 'an aal2 token passes too');
});

test('D14: no response is ever mfa_required, and the role check still runs first', async () => {
  for (const token of [TOKENS.admin, ADMIN_TOTP, TOKENS.user, mint('user', { aal: 'aal2' }), mint('admin', { aal: undefined })]) {
    const res = await guard(token);
    if (!res.ok) assert.notDeepEqual(await res.response.json(), { error: 'mfa_required' });
  }
  const res = await guard(TOKENS.user);                      // a plain user, aal1, no factors
  assert.equal(res.response.status, 403);
  assert.deepEqual(await res.response.json(), { error: 'forbidden' });
  delete roles[USER.id];
  assert.deepEqual(await (await guard(TOKENS.user)).response.json(), { error: 'forbidden' });
  roles[USER.id] = 'user';
  roles[ADMIN.id] = 'user';                                  // a demoted admin whose token is still valid
  const demoted = await guard(TOKENS.admin);
  roles[ADMIN.id] = 'super_admin';
  assert.deepEqual(await demoted.response.json(), { error: 'forbidden' });
});

test('D14: withSuperAdmin runs the handler for a super_admin at aal1', async () => {
  let ran = 0;
  const handler = withSuperAdmin(async () => { ran++; return Response.json({}); }, { env, fetch: mockFetch });
  assert.equal((await handler(request(TOKENS.admin), {})).status, 200);
  assert.equal(ran, 1);
});

// ---- Restore path (D14 "Turning TOTP back on later", step b): { requireTotp: true } brings back the D10.3 rules ----
// Not used by the real guard today. If it is turned back on: TOTP verified in this session (aal2, totp in amr) and a verified TOTP factor.

const withTotp = (patch = { factors: [TOTP_OK] }) => ({ requireTotp: true, fetch: patchAuthUser(patch) });
const totpGuard = (token, patch) => guard(token, withTotp(patch));

test('restore path: aal2 with totp in amr and a verified TOTP factor is allowed, and the result carries aal', async () => {
  const res = await totpGuard(ADMIN_TOTP);
  assert.equal(res.ok, true);
  assert.equal(res.aal, 'aal2');
  assert.equal(res.session_id, SESSION);
});

test('restore path: a super_admin at aal1 -> 403 mfa_required (the role check passed first, so the profile was read)', async () => {
  calls = [];
  await mfaRequired(await totpGuard(mint('admin', { aal: 'aal1', amr: AMR_TOTP })), 'aal1');
  assert.deepEqual(paths(), ['/auth/v1/user', '/rest/v1/profiles']);
  await mfaRequired(await totpGuard(mint('admin', { aal: undefined, amr: AMR_TOTP })), 'no aal claim counts as aal1');
});

test('restore path: only the exact string "aal2" passes', async () => {
  for (const aal of ['aal3', 'AAL2', 'aal 2', '', 'aal2 ', 2, true, null, ['aal2'], { level: 'aal2' }]) {
    await mfaRequired(await totpGuard(mint('admin', { aal, amr: AMR_TOTP })), JSON.stringify(aal));
  }
  assert.equal(aalOf({ aal: 'aal2' }), 'aal2');
  assert.equal(aalOf({ aal: 'aal1' }), 'aal1');
  assert.equal(aalOf({}), 'aal1');
  assert.equal(aalOf(null), 'aal1');
});

test('restore path: an aal2 token whose amr has no totp -> 403 mfa_required, even with a verified factor on the user', async () => {
  const cases = {
    'amr missing': undefined,
    'amr is empty': [],
    'password only': AMR_PASSWORD,
    'oauth only': [{ method: 'oauth', timestamp: 1 }],
    'totp only as a plain string, not { method }': ['totp'],
    'method has another case': [{ method: 'TOTP', timestamp: 1 }],
    'amr is an object, not a list': { method: 'totp' },
    'entries that are not objects': [null, 7, 'totp'],
  };
  for (const [name, amr] of Object.entries(cases)) await mfaRequired(await totpGuard(mint('admin', { aal: 'aal2', amr })), name);
  // totp anywhere in the list is enough (it is most recent first, but the guard does not depend on the order).
  assert.equal((await totpGuard(mint('admin', { aal: 'aal2', amr: [{ method: 'password' }, { method: 'totp' }] }))).ok, true);
  assert.equal(amrHasTotp({ amr: AMR_TOTP }), true);
  assert.equal(amrHasTotp({ amr: AMR_PASSWORD }), false);
  assert.equal(amrHasTotp({}), false);
  assert.equal(amrHasTotp(null), false);
});

test('restore path: an aal2 token but no verified TOTP factor -> 403 mfa_required (a factor unenrolled after login keeps aal2 until the next refresh)', async () => {
  const cases = {
    'factors is an empty list': { factors: [] },
    'factors is absent (Auth omits it when empty)': { factors: undefined },
    'factors is null': { factors: null },
    'factors is not a list': { factors: 'totp' },
    'a TOTP factor that was never verified': { factors: [{ ...TOTP_OK, status: 'unverified' }] },
    'a verified phone factor is not TOTP': { factors: [{ ...TOTP_OK, factor_type: 'phone' }] },
    'a verified webauthn factor is not TOTP': { factors: [{ ...TOTP_OK, factor_type: 'webauthn' }] },
    'a verified recovery-code factor is not TOTP': { factors: [{ ...TOTP_OK, factor_type: 'recovery_code' }] },
    'list entries that are not objects': { factors: [null, 'totp', 7] },
  };
  for (const [name, patch] of Object.entries(cases)) await mfaRequired(await totpGuard(ADMIN_TOTP, patch), name);
  // One verified TOTP factor among others is enough.
  const mixed = [{ ...TOTP_OK, status: 'unverified' }, { ...TOTP_OK, factor_type: 'phone' }, TOTP_OK];
  assert.equal((await totpGuard(ADMIN_TOTP, { factors: mixed })).ok, true);
  assert.equal(hasVerifiedTotp({ factors: [TOTP_OK] }), true);
  assert.equal(hasVerifiedTotp({}), false);
  assert.equal(hasVerifiedTotp(null), false);
});

test('restore path: a non-admin gets forbidden, never mfa_required (the role is checked first)', async () => {
  for (const token of [TOKENS.user, mint('user', { aal: 'aal2' }), mint('user', { aal: undefined })]) {
    const res = await totpGuard(token, { factors: undefined });
    assert.deepEqual(await res.response.json(), { error: 'forbidden' });
  }
  roles[ADMIN.id] = 'user';
  const res = await totpGuard(mint('admin', { aal: 'aal1' }), { factors: [] });
  roles[ADMIN.id] = 'super_admin';
  assert.deepEqual(await res.response.json(), { error: 'forbidden' });
});

test('restore path: mfa_required is checked on every request: an unenroll takes effect on the next call, with no cache', async () => {
  assert.equal((await guard(ADMIN_TOTP, { requireTotp: true, fetch: patchAuthUser({ factors: [TOTP_OK] }) })).ok, true);
  await mfaRequired(await guard(ADMIN_TOTP, { requireTotp: true }), 'after unenroll (the mock now lists no factor)');
});

test('restore path: withSuperAdmin does not run the handler for an aal1 super_admin', async () => {
  let ran = 0;
  const handler = withSuperAdmin(async () => { ran++; return Response.json({}); }, { env, fetch: mockFetch, requireTotp: true });
  const res = await handler(request(TOKENS.admin), {});
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'mfa_required' });
  assert.equal(ran, 0);
});

test('the guard needs the token\'s session_id (the console cookie is bound to it): missing or not a UUID -> 401', async () => {
  for (const session_id of [undefined, '', 'abc', 7, null, `${SESSION}; drop`]) {
    assert.equal((await guard(mint('admin', { session_id }))).response.status, 401, String(session_id));
  }
});
