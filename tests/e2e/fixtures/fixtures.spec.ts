import { test, expect, TEST_SUPABASE_URL, storageKey, decodeClaims, FIXTURE_PASSWORD, FIXTURE_TOTP_CODE, persona } from './index';
import type { Page } from '@playwright/test';

// Self-check of the Supabase fixtures. It talks to the mocked origin from the page with fetch(), exactly as supabase-js
// does, so it needs no Supabase-enabled build: any page of the app will do.
const call = (page: Page, method: string, path: string, opts: { token?: string | null; body?: unknown; accept?: string } = {}) =>
  page.evaluate(async ([base, method, path, token, body, accept]) => {
    const headers: Record<string, string> = { apikey: 'sb_publishable_x', 'content-type': 'application/json' };
    if (token) headers['authorization'] = `Bearer ${token}`;
    if (accept) headers['accept'] = accept as string;
    const r = await fetch(`${base}${path}`, { method: method as string, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: r.status, json, range: r.headers.get('content-range') };
  }, [TEST_SUPABASE_URL, method, path, opts.token ?? null, opts.body, opts.accept ?? null] as const);

const stored = (page: Page) => page.evaluate((k) => { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; }, storageKey());

test('super_admin at aal2: session in localStorage, totp in amr, verified factor from /user', async ({ page, supabase }) => {
  const sb = await supabase('super_admin_aal2');
  await page.goto('/');
  const s = await stored(page);
  expect(s).not.toBeNull();
  const c = decodeClaims(s.access_token);
  expect(c).toMatchObject({ aal: 'aal2', role: 'authenticated', aud: 'authenticated' });
  expect(c.amr[0].method).toBe('totp');
  const u = await call(page, 'GET', '/auth/v1/user', { token: s.access_token });
  expect(u.status).toBe(200);
  expect((u.json as any).factors).toEqual([expect.objectContaining({ factor_type: 'totp', status: 'verified' })]);
  expect(sb.unmocked).toEqual([]);
});

test('super_admin at aal1: TOTP challenge and verify upgrade the session to aal2; a wrong code is refused', async ({ page, supabase }) => {
  const sb = await supabase('super_admin_aal1');
  await page.goto('/');
  const s = await stored(page);
  expect(decodeClaims(s.access_token).aal).toBe('aal1');
  const fid = (s.user.factors[0] as { id: string }).id;
  const ch = await call(page, 'POST', `/auth/v1/factors/${fid}/challenge`, { token: s.access_token, body: {} });
  expect(ch.status).toBe(200);
  const bad = await call(page, 'POST', `/auth/v1/factors/${fid}/verify`, { token: s.access_token, body: { challenge_id: (ch.json as any).id, code: '000000' } });
  expect(bad.status).toBe(400);
  expect((bad.json as any).error_code).toBe('mfa_verification_failed');
  expect(sb.state().aal).toBe('aal1');
  const ok = await call(page, 'POST', `/auth/v1/factors/${fid}/verify`, { token: s.access_token, body: { challenge_id: (ch.json as any).id, code: FIXTURE_TOTP_CODE } });
  expect(ok.status).toBe(200);
  const up = decodeClaims((ok.json as any).access_token);
  expect(up.aal).toBe('aal2');
  expect(up.session_id).toBe(decodeClaims(s.access_token).session_id);
  expect(sb.state().aal).toBe('aal2');
});

test('anon: no stored session, /user is 401, profiles is refused', async ({ page, supabase }) => {
  const sb = await supabase('anon');
  await page.goto('/');
  expect(await stored(page)).toBeNull();
  expect((await call(page, 'GET', '/auth/v1/user', { token: null })).status).toBe(401);
  expect((await call(page, 'GET', '/rest/v1/profiles?select=role')).status).toBe(401);
  expect(sb.calls.map((c) => c.hasBearer)).toEqual([false, false]);
});

for (const [name, role] of [['customer', 'user'], ['pro', 'pro'], ['host', 'host'], ['super_admin_aal1', 'super_admin']] as const) {
  test(`${name}: profiles.role reads ${role} under RLS (own row only), as object and as array`, async ({ page, supabase }) => {
    await supabase(name);
    await page.goto('/');
    const s = await stored(page);
    const id = persona(name).id;
    const one = await call(page, 'GET', `/rest/v1/profiles?select=role&id=eq.${id}`, { token: s.access_token, accept: 'application/vnd.pgrst.object+json' });
    expect(one).toMatchObject({ status: 200, json: { role } });
    const arr = await call(page, 'GET', `/rest/v1/profiles?select=role&id=eq.${id}`, { token: s.access_token });
    expect(arr.json).toEqual([{ role }]);
    const other = await call(page, 'GET', '/rest/v1/profiles?select=role&id=eq.11111111-1111-4111-8111-111111111111', { token: s.access_token });
    expect(other).toMatchObject({ status: 200, json: [] }); // RLS: 200 with []
    const none = await call(page, 'GET', '/rest/v1/profiles?select=role&id=eq.11111111-1111-4111-8111-111111111111', { token: s.access_token, accept: 'application/vnd.pgrst.object+json' });
    expect(none.status).toBe(406);
  });
}

test('a user cannot change profiles.role (42501) but can change display_name', async ({ page, supabase }) => {
  await supabase('customer');
  await page.goto('/');
  const s = await stored(page);
  const id = persona('customer').id;
  const bad = await call(page, 'PATCH', `/rest/v1/profiles?id=eq.${id}`, { token: s.access_token, body: { role: 'super_admin' } });
  expect(bad.status).toBe(403);
  expect((bad.json as any).code).toBe('42501');
  expect((await call(page, 'PATCH', `/rest/v1/profiles?id=eq.${id}`, { token: s.access_token, body: { display_name: 'New Name' } })).status).toBe(204);
  const strangerRow = await call(page, 'PATCH', '/rest/v1/profiles?id=eq.11111111-1111-4111-8111-111111111111', { token: s.access_token, body: { display_name: 'x' } });
  expect(strangerRow).toMatchObject({ status: 200, json: [] });
});

test('role changed mid-session: the next read shows the new role; revoked session gives 403 session_not_found', async ({ page, supabase }) => {
  const sb = await supabase('super_admin_aal2');
  await page.goto('/');
  const s = await stored(page);
  const id = persona('super_admin_aal2').id;
  const q = `/rest/v1/profiles?select=role&id=eq.${id}`;
  expect((await call(page, 'GET', q, { token: s.access_token })).json).toEqual([{ role: 'super_admin' }]);
  sb.setRole('user');
  expect((await call(page, 'GET', q, { token: s.access_token })).json).toEqual([{ role: 'user' }]);
  sb.revokeSession();
  const u = await call(page, 'GET', '/auth/v1/user', { token: s.access_token });
  expect(u.status).toBe(403);
  expect((u.json as any).error_code).toBe('session_not_found');
  expect((await call(page, 'POST', '/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: 'x' } })).status).toBe(400);
});

test('password login: wrong password is the generic 400, the right one returns an aal1 session', async ({ page, supabase }) => {
  await supabase('anon');
  await page.goto('/');
  const bad = await call(page, 'POST', '/auth/v1/token?grant_type=password', { body: { email: 'a@b.test', password: 'nope' } });
  expect(bad.status).toBe(400);
  expect((bad.json as any).error_code).toBe('invalid_credentials');
  const ok = await call(page, 'POST', '/auth/v1/token?grant_type=password', { body: { email: 'a@b.test', password: FIXTURE_PASSWORD } });
  expect(ok.status).toBe(200);
  expect(decodeClaims((ok.json as any).access_token).aal).toBe('aal1');
});

test('logout: scope is recorded, the session is gone server-side, a reload does not bring it back', async ({ page, supabase }) => {
  const sb = await supabase('customer');
  await page.goto('/');
  const s = await stored(page);
  await call(page, 'POST', '/auth/v1/logout?scope=local', { token: s.access_token, body: {} });
  expect(sb.calls.at(-1)).toMatchObject({ method: 'POST', path: '/auth/v1/logout', query: '?scope=local', status: 204 });
  expect((await call(page, 'GET', '/auth/v1/user', { token: s.access_token })).status).toBe(401);
  await page.evaluate((k) => localStorage.removeItem(k), storageKey());
  await page.reload();
  expect(await stored(page)).toBeNull();
});

test('failNext, rest tables, rpc, delay and unmocked bookkeeping', async ({ page, supabase }) => {
  const sb = await supabase('customer', {
    tables: { bookings: [{ id: 'b1', status: 'requested' }], properties: (q) => (q.get('limit') === '0' ? [] : [{ id: 'p1' }]) },
    rpc: { create_booking: (a: unknown) => ({ status: 409, body: { message: 'conflict', args: a } }), quote_price: { total_cents: 12900 } },
    delayMs: 50,
  });
  await page.goto('/');
  const s = await stored(page);
  expect((await call(page, 'GET', '/rest/v1/bookings?select=id', { token: s.access_token })).json).toEqual([{ id: 'b1', status: 'requested' }]);
  expect((await call(page, 'GET', '/rest/v1/properties?limit=0', { token: s.access_token })).json).toEqual([]);
  expect((await call(page, 'GET', '/rest/v1/reviews', { token: s.access_token })).json).toEqual([]);
  expect((await call(page, 'POST', '/rest/v1/rpc/quote_price', { token: s.access_token, body: {} })).json).toEqual({ total_cents: 12900 });
  expect((await call(page, 'POST', '/rest/v1/rpc/create_booking', { token: s.access_token, body: { x: 1 } })).status).toBe(409);
  sb.failNext(/\/rest\/v1\/bookings/, 503, { message: 'down' });
  expect((await call(page, 'GET', '/rest/v1/bookings', { token: s.access_token })).status).toBe(503);
  expect((await call(page, 'GET', '/rest/v1/bookings', { token: s.access_token })).status).toBe(200);
  expect(sb.unmocked).toEqual([]);
  await call(page, 'POST', '/rest/v1/rpc/not_there', { token: s.access_token, body: {} });
  await call(page, 'GET', '/storage/v1/object/list', { token: s.access_token });
  expect(sb.unmocked.map((c) => c.path)).toEqual(['/rest/v1/rpc/not_there', '/storage/v1/object/list']);
});

test('any other Supabase project is blocked, never reached', async ({ page, supabase }) => {
  const sb = await supabase('anon');
  await page.goto('/');
  const r = await page.evaluate(() => fetch('https://someotherproject.supabase.co/auth/v1/health').then(() => 'reached', () => 'blocked'));
  expect(r).toBe('blocked');
  expect(sb.blockedHosts).toEqual(['someotherproject.supabase.co']);
});
