// @vitest-environment node
// D8 console password + __Host-cc_console cookie + CSRF (docs/04 sections 3.1 and 3.2; docs/06 rows C2-C4).
import { describe, it, expect } from 'vitest';
import {
  ABSOLUTE_MS, COOKIE_NAME, IDLE_MS, SECRET_ENV, checkCsrf, clearCookie, csrfToken, hashPassword, issueSession, readSession,
  requireSecret, revokeSid, verifyPassword,
} from '../../netlify/functions/_lib/console/cookie';
import { createMemoryStore } from '../../netlify/functions/_lib/console/common';

const SECRET = 'k'.repeat(48);
const SUB = '11111111-2222-4333-8444-555555555555';
const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const T0 = Date.UTC(2026, 11, 10, 15, 0, 0);
const token = { sub: SUB, session_id: SESSION };
const cookieOf = (setCookie: string) => setCookie.split(';')[0] as string;
const FAST = { N: 2 ** 14, r: 8, p: 1 }; // test speed only; production uses N=2^17

describe('console password (scrypt)', () => {
  it('round-trips and rejects a wrong password', async () => {
    const h = await hashPassword('correct horse battery staple!!', undefined, FAST);
    expect(h).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword('correct horse battery staple!!', h)).toBe(true);
    expect(await verifyPassword('correct horse battery staple!?', h)).toBe(false);
  });
  it('the default parameters are N=2^17, r=8, p=1', async () => {
    const h = await hashPassword('x'.repeat(20));
    expect(h.startsWith('scrypt$131072$8$1$')).toBe(true);
  });
  it('fails closed on a missing or malformed hash and on out-of-range parameters', async () => {
    const good = await hashPassword('p'.repeat(24), undefined, FAST);
    const parts = good.split('$');
    for (const stored of [undefined, '', 'bcrypt$x', 'scrypt$1$2', good.replace('scrypt', 'Scrypt'),
      ['scrypt', '1048577', ...parts.slice(2)].join('$'), ['scrypt', String(2 ** 21), ...parts.slice(2)].join('$'),
      ['scrypt', '1024', ...parts.slice(2)].join('$'), ['scrypt', parts[1], '8', '9', parts[4], parts[5]].join('$'),
      ['scrypt', parts[1], '8', '1', 'c2hvcnQ=', parts[5]].join('$')]) {
      expect(await verifyPassword('p'.repeat(24), stored as string | undefined), String(stored)).toBe(false);
    }
    for (const pw of [undefined, '', 42, 'x'.repeat(1025)]) expect(await verifyPassword(pw, good)).toBe(false);
  });
});

describe('console cookie', () => {
  it('uses the canonical secret name and refuses a short secret', () => {
    expect(SECRET_ENV).toBe('CONSOLE_COOKIE_SECRET');
    expect(() => requireSecret(undefined)).toThrow(/CONSOLE_COOKIE_SECRET/);
    expect(() => requireSecret('short')).toThrow();
  });

  it('is __Host-, Path=/, Secure, HttpOnly, SameSite=Strict, no Domain; payload bound to sub and session_id', () => {
    const { setCookie, session } = issueSession(SECRET, token, T0);
    expect(setCookie.startsWith(`${COOKIE_NAME}=`)).toBe(true);
    expect(setCookie).toContain('; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800');
    expect(setCookie.toLowerCase()).not.toContain('domain=');
    expect(session).toMatchObject({ sub: SUB, session_id: SESSION, iat: T0, last: T0, exp: T0 + ABSOLUTE_MS });
    expect(session.sid).toMatch(/^[0-9a-f]{32}$/);
  });

  it('the payload carries no assurance level: the cookie is bound to sub and session_id only', () => {
    const { setCookie, session } = issueSession(SECRET, token, T0);
    expect(Object.keys(session).sort()).toEqual(['exp', 'iat', 'last', 'session_id', 'sid', 'sub']);
    const body = cookieOf(setCookie).split('=')[1]!.split('.')[0]!;
    expect(JSON.parse(Buffer.from(body, 'base64url').toString())).not.toHaveProperty('aal');
  });

  it('login needs UUID sub/session_id (and no aal2: the session may be aal1)', () => {
    expect(() => issueSession(SECRET, { ...token, aal: 'aal1' } as typeof token, T0)).not.toThrow();
    expect(() => issueSession(SECRET, { ...token, session_id: null }, T0)).toThrow();
    expect(() => issueSession(SECRET, { ...token, sub: 'not-a-uuid' }, T0)).toThrow();
  });

  it('accepts a fresh cookie and re-signs it with a new last (exp never moves)', async () => {
    const { setCookie, session } = issueSession(SECRET, token, T0);
    const r = await readSession(cookieOf(setCookie), SECRET, token, { now: T0 + 10 * 60_000, revoked: createMemoryStore() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const again = await readSession(cookieOf(r.setCookie), SECRET, token, { now: T0 + 35 * 60_000, revoked: createMemoryStore() }); // idle measured from the re-sign
    expect(again.ok).toBe(true);
    if (again.ok) { expect(again.session.exp).toBe(session.exp); expect(again.session.last).toBe(T0 + 35 * 60_000); }
  });

  it('idle over 30 min or past 8 h → refused', async () => {
    const { setCookie } = issueSession(SECRET, token, T0);
    expect(await readSession(cookieOf(setCookie), SECRET, token, { now: T0 + IDLE_MS + 1, revoked: createMemoryStore() })).toEqual({ ok: false, reason: 'idle' });
    let c = cookieOf(setCookie);
    let t = T0;
    for (let i = 0; i < 17; i++) { // keep it busy every 29 minutes: still dies at 8 h
      t += 29 * 60_000;
      const r = await readSession(c, SECRET, token, { now: t, revoked: createMemoryStore() });
      if (!r.ok) { expect(r.reason).toBe('expired'); expect(t - T0).toBeGreaterThan(ABSOLUTE_MS); return; }
      c = cookieOf(r.setCookie);
    }
    throw new Error('cookie outlived the absolute limit');
  });

  it('a cookie for another user or another session is refused and its sid is to be revoked', async () => {
    const { setCookie, session } = issueSession(SECRET, token, T0);
    const c = cookieOf(setCookie);
    expect(await readSession(c, SECRET, { ...token, sub: '99999999-2222-4333-8444-555555555555' }, { now: T0, revoked: createMemoryStore() }))
      .toEqual({ ok: false, reason: 'user_mismatch', revoke: session.sid });
    expect(await readSession(c, SECRET, { ...token, session_id: '99999999-bbbb-4ccc-8ddd-eeeeeeeeeeee' }, { now: T0, revoked: createMemoryStore() }))
      .toEqual({ ok: false, reason: 'session_mismatch', revoke: session.sid });
    // An aal1 token is fine: the assurance level is not part of the binding any more.
    expect((await readSession(c, SECRET, { ...token, aal: 'aal1' } as typeof token, { now: T0, revoked: createMemoryStore() })).ok).toBe(true);
  });

  it('a cookie signed before the authenticator step was removed (it still has aal: aal2) is accepted and re-signed without aal', async () => {
    const { session } = issueSession(SECRET, token, T0);
    const { createHmac } = await import('node:crypto');
    const old = Buffer.from(JSON.stringify({ ...session, aal: 'aal2' })).toString('base64url');
    const sig = createHmac('sha256', SECRET).update(old).digest('base64url');
    const r = await readSession(`${COOKIE_NAME}=${old}.${sig}`, SECRET, token, { now: T0 + 1000, revoked: createMemoryStore() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.session).not.toHaveProperty('aal');
    const body = r.setCookie.split(';')[0]!.split('=')[1]!.split('.')[0]!;
    expect(JSON.parse(Buffer.from(body, 'base64url').toString())).not.toHaveProperty('aal');
  });

  it('a tampered, foreign-key or garbage cookie is refused; a revoked sid is refused', async () => {
    const { setCookie, session } = issueSession(SECRET, token, T0);
    const [body, sig] = cookieOf(setCookie).split('=')[1]!.split('.');
    const forged = Buffer.from(JSON.stringify({ ...session, sub: SUB, exp: T0 + 10 * ABSOLUTE_MS })).toString('base64url');
    expect((await readSession(`${COOKIE_NAME}=${forged}.${sig}`, SECRET, token, { now: T0, revoked: createMemoryStore() })).ok).toBe(false);
    expect(await readSession(cookieOf(setCookie), 'z'.repeat(48), token, { now: T0, revoked: createMemoryStore() })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(await readSession(`${COOKIE_NAME}=${body}`, SECRET, token, { now: T0, revoked: createMemoryStore() })).toEqual({ ok: false, reason: 'missing' });
    expect(await readSession(null, SECRET, token, { now: T0, revoked: createMemoryStore() })).toEqual({ ok: false, reason: 'missing' });
    const store = createMemoryStore();
    await revokeSid(store, session.sid, T0);
    expect(await readSession(cookieOf(setCookie), SECRET, token, { now: T0, revoked: store })).toEqual({ ok: false, reason: 'revoked' });
    expect(clearCookie()).toBe(`${COOKIE_NAME}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`);
  });
});

describe('CSRF (rows C2, C3, C4)', () => {
  const SITE = 'https://cleanconnectsf.netlify.app';
  const sid = 'a'.repeat(32);
  const req = (headers: Record<string, string>, method = 'POST') => new Request(`${SITE}/api/console/approve/x`, { method, headers });
  const good = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-console-csrf': csrfToken(SECRET, sid) };

  it('accepts the right Origin, same-origin fetch and the session-bound token', () => {
    expect(checkCsrf(req(good), SITE, SECRET, sid)).toBe(true);
    const { 'sec-fetch-site': _drop, ...noFetchSite } = good;
    expect(checkCsrf(req(noFetchSite), SITE, SECRET, sid)).toBe(true); // absent header is allowed; Origin still required
  });
  it('refuses a missing, null, foreign, preview or http Origin', () => {
    for (const origin of [undefined, 'null', 'https://evil.example', 'https://deploy-preview-3--cleanconnectsf.netlify.app', 'http://cleanconnectsf.netlify.app']) {
      const h: Record<string, string> = { ...good };
      if (origin === undefined) delete h.origin; else h.origin = origin;
      expect(checkCsrf(req(h), SITE, SECRET, sid), String(origin)).toBe(false);
    }
  });
  it('refuses same-site, cross-site and none', () => {
    for (const v of ['same-site', 'cross-site', 'none']) expect(checkCsrf(req({ ...good, 'sec-fetch-site': v }), SITE, SECRET, sid)).toBe(false);
  });
  it('refuses a missing, wrong or other-sid token', () => {
    const { 'x-console-csrf': _t, ...noToken } = good;
    expect(checkCsrf(req(noToken), SITE, SECRET, sid)).toBe(false);
    expect(checkCsrf(req({ ...good, 'x-console-csrf': 'nope' }), SITE, SECRET, sid)).toBe(false);
    expect(checkCsrf(req({ ...good, 'x-console-csrf': csrfToken(SECRET, 'b'.repeat(32)) }), SITE, SECRET, sid)).toBe(false);
  });
  it('CL-5: GET needs the token too; only login (no sid yet) skips it, and login must be a POST with Origin', () => {
    expect(checkCsrf(req({}, 'GET'), SITE, SECRET, sid)).toBe(false);
    expect(checkCsrf(req({ 'sec-fetch-site': 'same-origin' }, 'GET'), SITE, SECRET, sid)).toBe(false);
    expect(checkCsrf(req({ 'x-console-csrf': csrfToken(SECRET, sid) }, 'GET'), SITE, SECRET, sid)).toBe(true);
    expect(checkCsrf(req({ 'x-console-csrf': csrfToken(SECRET, sid), 'sec-fetch-site': 'cross-site' }, 'GET'), SITE, SECRET, sid)).toBe(false);
    expect(checkCsrf(req({ origin: SITE }), SITE, SECRET, null)).toBe(true);
    expect(checkCsrf(req({ origin: SITE }, 'GET'), SITE, SECRET, null)).toBe(false);
    expect(checkCsrf(req({}), SITE, SECRET, null)).toBe(false);
  });
  it('CL-17: a hash asking scrypt for 256 MiB or more is refused without running scrypt', async () => {
    const salt = Buffer.alloc(16, 1).toString('base64');
    const key = Buffer.alloc(32, 2).toString('base64');
    expect(await verifyPassword('pw', ['scrypt', 2 ** 18, 8, 1, salt, key].join('$'))).toBe(false); // 128*N*r = 256 MiB
    expect(await verifyPassword('pw', ['scrypt', 2 ** 20, 16, 1, salt, key].join('$'))).toBe(false);
  });
  it('CL-10: readSession refuses to run without the revoked store', async () => {
    const { setCookie } = issueSession(SECRET, token, T0);
    await expect(readSession(cookieOf(setCookie), SECRET, token, { now: T0 } as never)).rejects.toThrow(/revoked store/);
  });
});
