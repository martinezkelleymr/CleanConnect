import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authError, h, reset, setUrl, type FakeClient } from './helpers';

vi.mock('../../../src/auth/client', async () => {
  const { h } = await import('./helpers');
  return { getSupabase: () => h.client };
});
vi.mock('../../../src/auth/config', async () => {
  const { h } = await import('./helpers');
  return { isAuthConfigured: () => h.configured, SUPABASE_URL: 'https://x.test', SUPABASE_PUBLISHABLE_KEY: 'k' };
});

import { beginReset, setNewPassword } from '../../../src/auth/reset';

let c: FakeClient;
beforeEach(() => {
  c = reset();
});

const recovery = () =>
  ({ data: { session: {}, user: {}, redirectType: 'recovery' }, error: null }) as never;

async function startRecovery() {
  c.auth.exchangeCodeForSession.mockResolvedValueOnce(recovery());
  setUrl('/auth/reset?code=rc1');
  return beginReset();
}

describe('beginReset', () => {
  it('exchanges the recovery code and removes it from the address bar', async () => {
    expect(await startRecovery()).toEqual({ ok: true, data: undefined });
    expect(c.auth.exchangeCodeForSession).toHaveBeenCalledWith('rc1');
    expect(window.location.search).toBe('');
    expect(sessionStorage.getItem('cc.recovery')).toBe('pending');
  });

  it('only a recovery link starts a reset: any other code is refused and its session dropped', async () => {
    c.auth.exchangeCodeForSession.mockResolvedValueOnce({ data: { session: {}, user: {}, redirectType: null }, error: null } as never);
    setUrl('/auth/reset?code=signup-code');
    expect(await beginReset()).toEqual({ ok: false, messageKey: 'auth.error.linkExpired.title' });
    expect(c.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(sessionStorage.getItem('cc.recovery')).toBeNull();
  });

  it('a link opened in another browser (no verifier) says to use the same device', async () => {
    c.auth.exchangeCodeForSession.mockResolvedValueOnce({ data: { session: null, user: null, redirectType: null }, error: authError('flow_state_not_found', 404) } as never);
    setUrl('/auth/reset?code=rc2');
    expect(await beginReset()).toEqual({ ok: false, messageKey: 'auth.error.sameDevice.title' });
  });

  it('an expired or used link offers a new one; provider errors in the fragment too', async () => {
    c.auth.exchangeCodeForSession.mockResolvedValueOnce({ data: { session: null, user: null, redirectType: null }, error: authError('otp_expired', 403) } as never);
    setUrl('/auth/reset?code=rc3');
    expect(await beginReset()).toEqual({ ok: false, messageKey: 'auth.error.linkExpired.title' });
    setUrl('/auth/reset#error=access_denied&error_code=otp_expired');
    expect(await beginReset()).toEqual({ ok: false, messageKey: 'auth.error.linkExpired.title' });
    expect(window.location.hash).toBe('');
  });

  it('with no code it needs a recovery exchange already done in this tab', async () => {
    setUrl('/auth/reset');
    expect(await beginReset()).toEqual({ ok: false, messageKey: 'auth.error.linkExpired.title' }); // signed in, but not a recovery
    sessionStorage.setItem('cc.recovery', 'pending');
    expect(await beginReset()).toEqual({ ok: true, data: undefined }); // a reload of the reset page
    c.auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null });
    expect(await beginReset()).toEqual({ ok: false, messageKey: 'auth.error.linkExpired.title' });
  });

  it('not configured', async () => {
    h.configured = false;
    h.client = null;
    setUrl('/auth/reset?code=x');
    expect(await beginReset()).toEqual({ ok: false, messageKey: 'auth.notConfigured.body' });
    expect(window.location.search).toBe('');
  });
});

describe('setNewPassword', () => {
  it('saves the password, then signs out the OTHER sessions (in that order)', async () => {
    await startRecovery();
    expect(await setNewPassword('Abcdefghij12')).toEqual({ ok: true, data: undefined });
    expect(c.auth.updateUser).toHaveBeenCalledWith({ password: 'Abcdefghij12' });
    expect(c.auth.signOut).toHaveBeenCalledWith({ scope: 'others' });
    const order = [c.auth.updateUser.mock.invocationCallOrder[0]!, c.auth.signOut.mock.invocationCallOrder[0]!];
    expect(order[0]).toBeLessThan(order[1]!);
    expect(sessionStorage.getItem('cc.recovery')).toBeNull();
  });

  it.each(['Abcdefghi12', 'abcdefghij12', 'ABCDEFGHIJ12', 'Abcdefghijkl'])('rejects the weak password %j without a server call', async (pw) => {
    await startRecovery();
    expect(await setNewPassword(pw)).toEqual({ ok: false, messageKey: 'auth.error.password.rules' });
    expect(c.auth.updateUser).not.toHaveBeenCalled();
    expect(c.auth.signOut).not.toHaveBeenCalled();
  });

  it('refuses outside a recovery session', async () => {
    expect(await setNewPassword('Abcdefghij12')).toEqual({ ok: false, messageKey: 'auth.error.linkExpired.title' });
    expect(c.auth.updateUser).not.toHaveBeenCalled();
  });

  it('maps the same password and a server weak_password, and does not sign others out on failure', async () => {
    await startRecovery();
    c.auth.updateUser.mockResolvedValueOnce({ data: {}, error: authError('same_password', 422) });
    expect(await setNewPassword('Abcdefghij12')).toEqual({ ok: false, messageKey: 'auth.error.samePassword' });
    c.auth.updateUser.mockResolvedValueOnce({ data: {}, error: authError('weak_password', 422, 'AuthWeakPasswordError') });
    expect(await setNewPassword('Abcdefghij12')).toEqual({ ok: false, messageKey: 'auth.error.password.rules' });
    expect(c.auth.signOut).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('cc.recovery')).toBe('pending'); // can retry
  });

  it('if signing out the other sessions fails, it reports it and a retry finishes that step only', async () => {
    await startRecovery();
    c.auth.signOut.mockResolvedValueOnce({ error: authError(undefined, 500) });
    expect(await setNewPassword('Abcdefghij12')).toEqual({ ok: false, messageKey: 'auth.error.generic' });
    expect(sessionStorage.getItem('cc.recovery')).toBe('changed');
    expect(await setNewPassword('Abcdefghij12')).toEqual({ ok: true, data: undefined });
    expect(c.auth.updateUser).toHaveBeenCalledTimes(1); // the password is not changed twice
    expect(c.auth.signOut).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem('cc.recovery')).toBeNull();
  });

  it('not configured', async () => {
    h.configured = false;
    h.client = null;
    expect(await setNewPassword('Abcdefghij12')).toEqual({ ok: false, messageKey: 'auth.notConfigured.body' });
  });
});
