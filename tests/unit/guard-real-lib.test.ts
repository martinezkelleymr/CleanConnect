// @vitest-environment node
// Tests for netlify/functions/_lib/guard.ts against the REAL @supabase/supabase-js (auth-js getClaims included).
// Only globalThis.fetch is stubbed: no network, no real Supabase (docs/05). The question these tests answer is
// "which tokens make the guard call out to Supabase Auth?" (auth-js 2.120.0 getClaims silently falls back to
// GET /auth/v1/user when alg is not asymmetric, kid is missing, or kid is unknown).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireUser } from '../../netlify/functions/_lib/guard';

const KEY = 'sb_publishable_test';
const REAL_KID = '8ef9ceab-a688-4f92-b370-835145c1ba30';
const USER_ID = '22222222-2222-2222-2222-222222222222';
const SESSION = '33333333-3333-3333-3333-333333333333';

// auth-js keeps the fetched JWKS in a module-level cache keyed by the project host, so every test gets its own host.
let n = 0;
let url: string;
let env: Record<string, string>;

const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const claims = () => ({
  sub: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  iss: `${url}/auth/v1`,
  exp: Math.floor(Date.now() / 1000) + 3600,
  session_id: SESSION,
  aal: 'aal1',
  amr: [{ method: 'password', timestamp: 1796774000 }],
  is_anonymous: false,
});
const forged = (header: unknown, payload: unknown = claims()) => `${b64(header)}.${b64(payload)}.Zm9yZ2Vk`;
const req = (token: string) => new Request('https://site.test/api/x', { headers: { authorization: `Bearer ${token}` } });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
const seen = () => fetchMock.mock.calls.map((c) => String((c[0] as Request | string | URL) instanceof Request ? (c[0] as Request).url : c[0]));

beforeEach(() => {
  url = `https://proj${++n}.supabase.test`;
  env = { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: KEY };
  // Default: any call at all is a failure of the guard's promise, and answers like an outage so it cannot pass by luck.
  fetchMock = vi.fn(async () => json({ msg: 'unexpected call' }, 500));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('forged or odd token headers: 401 and not one fetch (real supabase-js)', () => {
  const cases: Array<[string, unknown]> = [
    ['alg none', { alg: 'none', typ: 'JWT', kid: REAL_KID }],
    ['alg none, no kid', { alg: 'none' }],
    ['HS256 with the real kid', { alg: 'HS256', typ: 'JWT', kid: REAL_KID }],
    ['HS256 with no kid (the legacy-secret shape)', { alg: 'HS256', typ: 'JWT' }],
    ['ES256 without a kid', { alg: 'ES256', typ: 'JWT' }],
    ['ES256 with an empty kid', { alg: 'ES256', kid: '' }],
    ['ES256 with a non-string kid', { alg: 'ES256', kid: 42 }],
    ['ES256 with a kid outside the allowed set', { alg: 'ES256', kid: 'a/b?c=d' }],
    ['ES256 with a 129-character kid', { alg: 'ES256', kid: 'k'.repeat(129) }],
    ['no alg', { typ: 'JWT', kid: REAL_KID }],
    ['lower-case es256', { alg: 'es256', kid: REAL_KID }],
  ];

  it.each(cases)('%s', async (_name, header) => {
    const r = await requireUser(req(forged(header)), { mode: 'claims', env });
    expect(r).toEqual({ ok: false, status: 401, code: 'invalid_token' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('also in mode "user" (super_admin routes)', async () => {
    const r = await requireUser(req(forged({ alg: 'HS256', kid: REAL_KID })), { mode: 'user', env });
    expect(r).toEqual({ ok: false, status: 401, code: 'invalid_token' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('malformed segments (valid base64url that is not a JSON object): 401, not 503, no fetch', async () => {
    const enc = (s: string) => Buffer.from(s).toString('base64url');
    const good = b64({ alg: 'ES256', kid: REAL_KID });
    const goodPayload = b64(claims());
    const bad = [enc('not json at all'), enc('{"alg":'), enc('[]'), enc('"ES256"'), enc('null'), enc('42'), enc(''), 'h'];
    for (const b of bad) {
      // Only non-empty segments pass the JWT shape check; an empty one is refused even earlier. Either way: 401.
      for (const token of [`${b}.${goodPayload}.c2ln`, `${good}.${b}.c2ln`]) {
        const r = await requireUser(req(token), { mode: 'claims', env });
        expect(r).toEqual({ ok: false, status: 401, code: 'invalid_token' });
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('RS256 and EdDSA with the real kid: 401 invalid_token (it used to be 503 auth_unavailable), no fetch', async () => {
    for (const alg of ['RS256', 'RS384', 'PS256', 'EdDSA', 'ES384', 'ES512']) {
      const r = await requireUser(req(forged({ alg, typ: 'JWT', kid: REAL_KID })), { mode: 'claims', env });
      expect(r).toEqual({ ok: false, status: 401, code: 'invalid_token' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('well-formed ES256 tokens (real supabase-js, real WebCrypto signature check)', () => {
  const sign = async (privateKey: CryptoKey, header: unknown, payload: unknown) => {
    const signingInput = `${b64(header)}.${b64(payload)}`;
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(signingInput));
    return { signingInput, token: `${signingInput}.${Buffer.from(sig).toString('base64url')}` };
  };
  const newKeyPair = async (kid: string) => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid, alg: 'ES256', use: 'sig', key_ops: ['verify'] };
    return { privateKey: pair.privateKey, jwk };
  };

  it('a validly signed token with a known kid passes with ONE fetch (the JWKS), and never calls /user', async () => {
    const { privateKey, jwk } = await newKeyPair(REAL_KID);
    fetchMock.mockImplementation(async () => json({ keys: [jwk] }));
    const { token } = await sign(privateKey, { alg: 'ES256', typ: 'JWT', kid: REAL_KID }, claims());

    const r = await requireUser(req(token), { mode: 'claims', env });
    expect(r.ok).toBe(true);
    expect(seen()).toEqual([`${url}/auth/v1/.well-known/jwks.json`]);
  });

  it('a bad signature with the known kid: 401, only the JWKS was fetched', async () => {
    const { privateKey, jwk } = await newKeyPair(REAL_KID);
    const other = await newKeyPair(REAL_KID); // signed by a different key than the one published
    fetchMock.mockImplementation(async () => json({ keys: [jwk] }));
    const { token } = await sign(other.privateKey, { alg: 'ES256', typ: 'JWT', kid: REAL_KID }, claims());
    void privateKey;

    const r = await requireUser(req(token), { mode: 'claims', env });
    expect(r).toEqual({ ok: false, status: 401, code: 'invalid_token' });
    expect(seen()).toEqual([`${url}/auth/v1/.well-known/jwks.json`]);
  });

  it('an expired token with an unknown kid: 401 with no fetch at all (auth-js checks exp first)', async () => {
    const { privateKey } = await newKeyPair('some-other-kid');
    const { token } = await sign(privateKey, { alg: 'ES256', kid: 'some-other-kid' }, { ...claims(), exp: Math.floor(Date.now() / 1000) - 60 });
    const r = await requireUser(req(token), { mode: 'claims', env });
    expect(r).toEqual({ ok: false, status: 401, code: 'invalid_token' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ACCEPTED LIMIT: an unknown kid costs one JWKS fetch plus one /user call, and is refused with 401', async () => {
    // This documents the case the guard does not stop locally (see hasAcceptableHeader in guard.ts and the runbook).
    // If this number grows, the guard has started leaking more work to Supabase Auth for forged tokens: investigate.
    const { jwk } = await newKeyPair(REAL_KID);
    fetchMock.mockImplementation(async (input: unknown) => {
      const u = String(input instanceof Request ? input.url : input);
      if (u.endsWith('/.well-known/jwks.json')) return json({ keys: [jwk] });
      if (u.endsWith('/auth/v1/user')) return json({ code: 401, error_code: 'bad_jwt', msg: 'invalid JWT' }, 401);
      return json({ msg: 'unexpected' }, 500);
    });
    const { privateKey } = await newKeyPair('forged-kid-1');
    const { token } = await sign(privateKey, { alg: 'ES256', kid: 'forged-kid-1' }, claims());

    const r = await requireUser(req(token), { mode: 'claims', env });
    expect(r).toEqual({ ok: false, status: 401, code: 'invalid_token' });
    expect(seen()).toEqual([`${url}/auth/v1/.well-known/jwks.json`, `${url}/auth/v1/user`]);
  });
});
