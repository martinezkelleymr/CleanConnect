// @vitest-environment node
// The console gate after the authenticator (TOTP, aal2) requirement was removed on purpose by the project lead.
// The REAL guard (netlify/functions/_lib/guard.ts) runs over a mocked supabase-js, wired into the console and chat
// handlers: no real Supabase, Claude or GitHub call. Gate: Supabase sign-in at aal1, role super_admin read fresh,
// the console password, and the __Host-cc_console cookie bound to sub and session_id.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { guard } from '../../netlify/functions/_lib/guard';
import { COOKIE_NAME } from '../../netlify/functions/_lib/console/cookie';
import { ConsoleClient, createHarness, CONSOLE_PASSWORD, SITE, type Harness } from '../support/console-harness';

const ids = {
  admin: '11111111-1111-4111-8111-111111111111',
  customer: '22222222-2222-4222-8222-222222222222',
};
const SESSION_A = '33333333-3333-4333-8333-333333333333';
const SESSION_B = '44444444-4444-4444-8444-444444444444';
const URL_ = 'https://proj.supabase.test';
const GUARD_ENV = { SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' };
const PASSWORD_AMR = [{ method: 'password', timestamp: 1796774000 }];

const world = vi.hoisted(() => ({ roles: {} as Record<string, string | undefined>, factors: {} as Record<string, unknown> }));

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const payloadOf = (t: string) => JSON.parse(Buffer.from(t.split('.')[1] as string, 'base64url').toString('utf8'));

vi.mock('@supabase/supabase-js', async (importActual) => ({
  ...(await importActual<typeof import('@supabase/supabase-js')>()),
  createClient: (_url: string, _key: string, opts: { global: { headers: { Authorization: string } } }) => {
    const token = opts.global.headers.Authorization.replace(/^Bearer /, '');
    return {
      auth: {
        getClaims: async (t: string) => ({ data: { claims: payloadOf(t), header: {}, signature: new Uint8Array() }, error: null }),
        getUser: async (t: string) => {
          const c = payloadOf(t);
          return { data: { user: { id: c.sub, aud: 'authenticated', role: 'authenticated', is_anonymous: false, email: c.email, factors: world.factors[c.sub] } }, error: null };
        },
      },
      from: () => ({
        select: () => ({
          eq: async (_col: string, val: string) => ({ data: world.roles[val] ? [{ role: world.roles[val] }] : [], error: null }),
        }),
      }),
    };
  },
}));

/** A project-shaped token: ES256 header with a kid, a readable payload, a fake signature (supabase-js is mocked). */
const mint = (who: keyof typeof ids, extra: Record<string, unknown> = {}) =>
  `${b64({ alg: 'ES256', typ: 'JWT', kid: '8ef9ceab-a688-4f92-b370-835145c1ba30' })}.${b64({
    sub: ids[who], email: `${who}@example.test`, aud: 'authenticated', role: 'authenticated', iss: `${URL_}/auth/v1`,
    exp: Math.floor(Date.now() / 1000) + 3600, is_anonymous: false, session_id: SESSION_A, aal: 'aal1', amr: PASSWORD_AMR, ...extra,
  })}.sig`;

const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const outcome = async (r: Response) => [r.status, (await json(r)).error] as const;

let h: Harness;
beforeEach(async () => {
  world.roles = { [ids.admin]: 'super_admin', [ids.customer]: 'user' };
  world.factors = {}; // no authenticator: the lead's factor is deleted in SQL
  h = await createHarness({ guard: (req) => guard(req, { role: 'super_admin', env: GUARD_ENV }) });
});
const client = (who: keyof typeof ids, extra: Record<string, unknown> = {}) => {
  const c = new ConsoleClient(h);
  c.token = mint(who, extra);
  return c;
};

describe('console gate without an authenticator (aal1)', () => {
  it('a super_admin at aal1 with the console password and the console cookie is allowed', async () => {
    const c = client('admin'); // aal1, password sign-in, no factors, no aal2
    const login = await c.login();
    expect(login.status).toBe(200);
    const set = login.headers.get('set-cookie') ?? '';
    expect(set).toMatch(new RegExp(`^${COOKIE_NAME}=.+; Path=/; Secure; HttpOnly; SameSite=Strict`));
    const payload = JSON.parse(Buffer.from(set.split(';')[0]!.split('=')[1]!.split('.')[0]!, 'base64url').toString());
    expect(payload).toMatchObject({ sub: ids.admin, session_id: SESSION_A });
    expect(payload).not.toHaveProperty('aal');
    const s = await c.send('GET', '/api/console/session');
    expect(s.status).toBe(200);
    expect((await json(s)).user_id).toBe(ids.admin);
    expect((await c.send('GET', '/api/console/agents')).status).toBe(200);
  });

  it('also allowed: a Google sign-in (oauth amr), a token with no aal or amr claim, and a lead who still has a TOTP factor', async () => {
    for (const extra of [
      { amr: [{ method: 'oauth', timestamp: 1 }] },
      { aal: undefined, amr: undefined },
      { aal: 'aal2', amr: [{ method: 'totp', timestamp: 2 }, ...PASSWORD_AMR] },
    ]) {
      const c = client('admin', extra);
      expect((await c.login()).status).toBe(200);
      expect((await c.send('GET', '/api/console/agents')).status).toBe(200);
    }
    world.factors[ids.admin] = [{ id: 'f1', factor_type: 'totp', status: 'verified' }];
    const c = client('admin'); // a verified factor exists but this session is aal1: no challenge, no refusal
    expect((await c.login()).status).toBe(200);
  });

  it('never answers mfa_required: the code does not exist any more', async () => {
    for (const extra of [{}, { aal: undefined }, { aal: 'aal2' }]) {
      const c = client('admin', extra);
      const r = await c.send('GET', '/api/console/agents');
      expect((await json(r)).error).not.toBe('mfa_required');
    }
  });

  it('the console password is still required: wrong password is 403 invalid_password; no cookie is 401 console_session_required', async () => {
    const c = client('admin');
    expect(await outcome(await c.login('not-the-console-password'))).toEqual([403, 'invalid_password']);
    expect(await outcome(await c.send('GET', '/api/console/agents'))).toEqual([401, 'console_session_required']);
    expect((await c.login(CONSOLE_PASSWORD)).status).toBe(200);
  });

  it('the CSRF token is still required on every console route, GET included', async () => {
    const c = client('admin');
    await c.login();
    c.csrf = null;
    expect(await outcome(await c.send('GET', '/api/console/agents'))).toEqual([403, 'csrf_failed']);
  });

  it('a non-super_admin is still refused: 403 forbidden at login, whatever the token says', async () => {
    for (const extra of [{}, { aal: 'aal2', amr: [{ method: 'totp', timestamp: 2 }, ...PASSWORD_AMR] }]) {
      const c = client('customer', extra);
      expect(await outcome(await c.login())).toEqual([403, 'forbidden']);
      expect(await outcome(await c.send('GET', '/api/console/agents'))).toEqual([403, 'forbidden']);
    }
    // Even with a valid console password, a valid-looking cookie from the admin and user_metadata claiming super_admin.
    const admin = client('admin');
    await admin.login();
    const thief = client('customer', { user_metadata: { role: 'super_admin' }, app_metadata: { role: 'super_admin' } });
    thief.cookie = admin.cookie;
    thief.csrf = admin.csrf;
    expect(await outcome(await thief.send('GET', '/api/console/agents'))).toEqual([403, 'forbidden']);
  });

  it('a user with no profile row is refused', async () => {
    delete world.roles[ids.customer];
    expect(await outcome(await client('customer').login())).toEqual([403, 'forbidden']);
  });

  it('the role is read fresh: a demotion takes effect on the next request, and the cookie alone does not help', async () => {
    const c = client('admin');
    await c.login();
    expect((await c.send('GET', '/api/console/agents')).status).toBe(200);
    world.roles[ids.admin] = 'user';
    expect(await outcome(await c.send('GET', '/api/console/agents'))).toEqual([403, 'forbidden']);
  });

  it('the cookie is still bound to the Supabase session: signing in again (a new session_id) needs the console password again', async () => {
    const first = client('admin');
    await first.login();
    const second = client('admin', { session_id: SESSION_B });
    second.cookie = first.cookie;
    second.csrf = first.csrf;
    const r = await second.send('GET', '/api/console/agents');
    expect(await outcome(r)).toEqual([401, 'console_session_required']);
    expect(r.headers.get('set-cookie')).toMatch(/Max-Age=0/);
    // ...and the old cookie is dead for the old session too (its sid was revoked).
    expect(await outcome(await first.send('GET', '/api/console/agents'))).toEqual([401, 'console_session_required']);
    expect((await second.login()).status).toBe(200);
  });

  it('the cookie is still bound to the user: another super_admin cannot reuse it', async () => {
    world.roles[ids.customer] = 'super_admin';
    const a = client('admin');
    await a.login();
    const b = client('customer');
    b.cookie = a.cookie;
    b.csrf = a.csrf;
    expect(await outcome(await b.send('GET', '/api/console/agents'))).toEqual([401, 'console_session_required']);
  });

  it('a token without a session_id cannot open the console: 401 invalid_token', async () => {
    expect(await outcome(await client('admin', { session_id: undefined }).login())).toEqual([401, 'invalid_token']);
  });

  it('chat passes the same gate at aal1 (it stops later, at chat_not_configured, because no Claude key is set in this test)', async () => {
    const c = client('admin');
    await c.login();
    const r = await c.send('POST', '/api/agent-chat', { agent: 'pwa-mobile-expert', messages: [{ role: 'user', content: 'hi' }] });
    expect(await outcome(r)).toEqual([503, 'chat_not_configured']);
    const customer = client('customer');
    expect(await outcome(await customer.send('POST', '/api/agent-chat', { agent: 'pwa-mobile-expert', messages: [{ role: 'user', content: 'hi' }] }))).toEqual([403, 'forbidden']);
    expect(SITE).toBeTruthy();
  });
});
