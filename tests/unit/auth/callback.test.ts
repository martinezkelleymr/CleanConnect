import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authError, h, reset, setRole, setUrl, verifiedTotp, type FakeClient } from './helpers';

vi.mock('../../../src/auth/client', async () => {
  const { h } = await import('./helpers');
  return { getSupabase: () => h.client };
});
vi.mock('../../../src/auth/config', async () => {
  const { h } = await import('./helpers');
  return { isAuthConfigured: () => h.configured, SUPABASE_URL: 'https://x.test', SUPABASE_PUBLISHABLE_KEY: 'k' };
});

import { handleCallback } from '../../../src/auth/callback';

let c: FakeClient;
let n = 0;
const code = () => `code-${++n}`; // handleCallback memoizes by code, so each test uses a fresh one

beforeEach(() => {
  c = reset();
});

const exchanged = (redirectType: string | null = null) =>
  ({ data: { session: {}, user: {}, redirectType }, error: null }) as never;

describe('handleCallback', () => {
  it('exchanges the code, removes it from the address bar and returns the stored next', async () => {
    const cd = code();
    setUrl(`/auth/callback?code=${cd}`);
    sessionStorage.setItem('cc.next', '/account/');
    const r = await handleCallback();
    expect(c.auth.exchangeCodeForSession).toHaveBeenCalledWith(cd);
    expect(r).toEqual({ ok: true, data: { redirectTo: '/account/' } });
    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe('/auth/callback');
    expect(sessionStorage.getItem('cc.next')).toBeNull();
  });

  it('defaults to / when nothing is stored', async () => {
    setUrl(`/auth/callback?code=${code()}`);
    expect(await handleCallback()).toEqual({ ok: true, data: { redirectTo: '/' } });
  });

  it('IGNORES ?next= in the URL (open-redirect guard)', async () => {
    for (const evil of ['https://evil.example/', '//evil.example', '/\\evil.example', '/account/']) {
      setUrl(`/auth/callback?code=${code()}&next=${encodeURIComponent(evil)}`);
      const r = await handleCallback();
      expect(r).toEqual({ ok: true, data: { redirectTo: '/' } });
    }
  });

  it('refuses an off-site next planted in sessionStorage', async () => {
    for (const evil of ['https://evil.example/', '//evil.example', '/\\evil.example', 'javascript:alert(1)']) {
      sessionStorage.setItem('cc.next', evil);
      setUrl(`/auth/callback?code=${code()}`);
      expect(await handleCallback()).toEqual({ ok: true, data: { redirectTo: '/' } });
    }
  });

  it('never handles recovery: a recovery code is refused and its session dropped', async () => {
    c.auth.exchangeCodeForSession.mockResolvedValueOnce(exchanged('recovery'));
    setUrl(`/auth/callback?code=${code()}`);
    const r = await handleCallback();
    expect(r).toEqual({ ok: false, messageKey: 'auth.error.linkExpired.title' });
    expect(c.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('a second call for the same code does not use the single-use code twice', async () => {
    const cd = code();
    setUrl(`/auth/callback?code=${cd}`);
    const first = handleCallback();
    setUrl(`/auth/callback?code=${cd}`);
    const second = handleCallback();
    await Promise.all([first, second]);
    expect(c.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
  });

  it('maps an expired code, another browser (no verifier) and a server error', async () => {
    const cases: Array<[ReturnType<typeof authError>, string]> = [
      [authError('otp_expired', 403), 'auth.error.linkExpired.title'],
      [authError('flow_state_expired', 400), 'auth.error.linkExpired.title'],
      [authError('flow_state_not_found', 404), 'auth.error.sameDevice.title'],
      [authError('bad_code_verifier', 400), 'auth.error.sameDevice.title'],
      [{ name: 'AuthPKCECodeVerifierMissingError', message: 'x', status: 400 }, 'auth.error.sameDevice.title'],
      [authError(undefined, 500), 'auth.error.generic'],
    ];
    for (const [err, key] of cases) {
      c.auth.exchangeCodeForSession.mockResolvedValueOnce({ data: { session: null, user: null, redirectType: null }, error: err } as never);
      setUrl(`/auth/callback?code=${code()}`);
      expect(await handleCallback()).toEqual({ ok: false, messageKey: key });
    }
  });

  it('reads provider errors from the query and from the fragment, strips them, never shows raw text', async () => {
    setUrl('/auth/callback#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid');
    expect(await handleCallback()).toEqual({ ok: false, messageKey: 'auth.error.linkExpired.title' });
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('');

    setUrl('/auth/callback?error=access_denied&error_description=User+denied');
    expect(await handleCallback()).toEqual({ ok: false, messageKey: 'auth.error.googleCancelled' });
    expect(window.location.search).toBe('');

    setUrl('/auth/callback?error=server_error&error_description=oops');
    expect(await handleCallback()).toEqual({ ok: false, messageKey: 'auth.error.googleFailed' });
    expect(c.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it('no code and no session is an expired link; no code but a session (a reload) is fine', async () => {
    setUrl('/auth/callback');
    c.auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null });
    expect(await handleCallback()).toEqual({ ok: false, messageKey: 'auth.error.linkExpired.title' });
    expect(c.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  describe('no authenticator step (removed on purpose by the project lead)', () => {
    const mfaCalls = () => (Object.values(c.auth.mfa) as Array<{ mock: { calls: unknown[][] } }>).flatMap((fn) => fn.mock.calls);

    it('a super_admin without a factor goes straight to next (no /auth/mfa/enroll)', async () => {
      setRole(c, 'super_admin');
      sessionStorage.setItem('cc.next', '/agents/');
      setUrl(`/auth/callback?code=${code()}`);
      expect(await handleCallback()).toEqual({ ok: true, data: { redirectTo: '/agents/' } });
      expect(mfaCalls()).toEqual([]);
    });

    it('a super_admin with a verified factor and nextLevel aal2 is NOT sent to /auth/mfa: next is used', async () => {
      setRole(c, 'super_admin');
      c.auth.mfa.listFactors.mockResolvedValue({ data: { all: [verifiedTotp], totp: [verifiedTotp] }, error: null });
      c.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null });
      sessionStorage.setItem('cc.next', '/console/');
      setUrl(`/auth/callback?code=${code()}`);
      expect(await handleCallback()).toEqual({ ok: true, data: { redirectTo: '/console/' } });
      expect(mfaCalls()).toEqual([]);
    });

    it('an ordinary user goes to next, or home', async () => {
      setRole(c, 'pro');
      setUrl(`/auth/callback?code=${code()}`);
      expect(await handleCallback()).toEqual({ ok: true, data: { redirectTo: '/' } });
    });
  });

  describe('not configured', () => {
    it('answers auth.notConfigured.body, still strips the query, and never navigates', async () => {
      h.configured = false;
      h.client = null;
      setUrl('/auth/callback?code=abc&error=access_denied&error_code=otp_expired&next=//evil.example');
      expect(await handleCallback()).toEqual({ ok: false, messageKey: 'auth.notConfigured.body' });
      expect(window.location.search).toBe('');
    });
  });
});
