import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authError, h, reset, setRole, verifiedTotp, type FakeClient } from './helpers';

vi.mock('../../../src/auth/client', async () => {
  const { h } = await import('./helpers');
  return { getSupabase: () => h.client };
});
const pwa = vi.hoisted(() => ({ clearAppCaches: vi.fn(async (): Promise<void> => undefined) }));
vi.mock('../../../src/pwa', () => pwa);
vi.mock('../../../src/auth/config', async () => {
  const { h } = await import('./helpers');
  return { isAuthConfigured: () => h.configured, SUPABASE_URL: 'https://x.test', SUPABASE_PUBLISHABLE_KEY: 'k' };
});

import {
  continueWithGoogle,
  forgotPassword,
  getSessionUser,
  logIn,
  logOut,
  normalizeEmailCode,
  onAuthChange,
  resendConfirmation,
  signUp,
  updateProfile,
  verifySignupCode,
} from '../../../src/auth/flows';

let c: FakeClient;
beforeEach(() => {
  c = reset();
  pwa.clearAppCaches.mockReset();
  pwa.clearAppCaches.mockResolvedValue(undefined);
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

const strong = 'Abcdefghij12';

describe('signUp', () => {
  it('sends the callback URL and only locale in metadata, never a role', async () => {
    const r = await signUp({ email: ' Ana@Example.com ', password: strong, locale: 'es' });
    expect(r).toEqual({ ok: true, data: undefined });
    const arg = c.auth.signUp.mock.calls[0]![0] as {
      email: string;
      password: string;
      options: { emailRedirectTo: string; data: Record<string, string> };
    };
    expect(arg.email).toBe('Ana@Example.com');
    expect(arg.options.emailRedirectTo).toBe(`${window.location.origin}/auth/callback`);
    expect(arg.options.data).toEqual({ locale: 'es' });
    expect(JSON.stringify(arg)).not.toMatch(/role|super_admin/);
  });

  it('passes a trimmed display name (80 characters at most) and nothing else', async () => {
    await signUp({ email: 'a@b.co', password: strong, displayName: `  ${'x'.repeat(100)} `, locale: 'en' });
    const arg = c.auth.signUp.mock.calls[0]![0] as { options: { data: Record<string, string> } };
    expect(Object.keys(arg.options.data).sort()).toEqual(['display_name', 'locale']);
    expect(arg.options.data.display_name).toHaveLength(80);
  });

  it('ignores any role smuggled in through the input object', async () => {
    await signUp({ email: 'a@b.co', password: strong, locale: 'en', role: 'super_admin' } as never);
    expect(JSON.stringify(c.auth.signUp.mock.calls[0])).not.toContain('super_admin');
  });

  it.each(['Abcdefghi12', 'abcdefghij12', 'ABCDEFGHIJ12', 'Abcdefghijkl', ''])(
    'rejects the weak password %j before calling the server',
    async (pw) => {
      expect(await signUp({ email: 'a@b.co', password: pw, locale: 'en' })).toEqual({
        ok: false,
        messageKey: 'auth.error.password.rules',
      });
      expect(c.auth.signUp).not.toHaveBeenCalled();
    },
  );

  it('rejects an empty or malformed email', async () => {
    expect(await signUp({ email: '  ', password: strong, locale: 'en' })).toEqual({
      ok: false,
      messageKey: 'auth.error.email.required',
    });
    expect(await signUp({ email: 'nope', password: strong, locale: 'en' })).toEqual({
      ok: false,
      messageKey: 'auth.error.email.invalid',
    });
    expect(c.auth.signUp).not.toHaveBeenCalled();
  });

  it('looks the same for an already-registered address (no account hint)', async () => {
    c.auth.signUp.mockResolvedValueOnce({ data: { user: {}, session: null }, error: authError('user_already_exists', 422) });
    expect(await signUp({ email: 'a@b.co', password: strong, locale: 'en' })).toEqual({ ok: true, data: undefined });
  });

  it('hides the per-user email cooldown too', async () => {
    c.auth.signUp.mockResolvedValueOnce({ data: { user: {}, session: null }, error: authError('over_email_send_rate_limit', 429) });
    expect((await signUp({ email: 'a@b.co', password: strong, locale: 'en' })).ok).toBe(true);
  });

  it('maps a server weak_password to the rules text, an IP limit and the network', async () => {
    c.auth.signUp.mockResolvedValueOnce({ data: { user: {}, session: null }, error: authError('weak_password', 422, 'AuthWeakPasswordError') });
    expect(await signUp({ email: 'a@b.co', password: strong, locale: 'en' })).toEqual({ ok: false, messageKey: 'auth.error.password.rules' });
    c.auth.signUp.mockResolvedValueOnce({ data: { user: {}, session: null }, error: authError('over_request_rate_limit', 429) });
    expect(await signUp({ email: 'a@b.co', password: strong, locale: 'en' })).toEqual({ ok: false, messageKey: 'auth.error.rateLimitedEmail' });
    c.auth.signUp.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await signUp({ email: 'a@b.co', password: strong, locale: 'en' })).toEqual({ ok: false, messageKey: 'auth.error.network' });
  });
});

describe('logIn', () => {
  it('returns no MFA flags for an ordinary user', async () => {
    expect(await logIn({ email: 'a@b.co', password: 'x' })).toEqual({ ok: true, data: { needsMfa: false, needsEnroll: false } });
    expect(c.auth.signInWithPassword).toHaveBeenCalledWith({ email: 'a@b.co', password: 'x' });
  });

  it('wrong password, unknown account and social-only account give the SAME message', async () => {
    const results = [];
    for (const err of [
      authError('invalid_credentials', 400),
      authError('user_not_found', 400),
      authError(undefined, 400),
      authError('invalid_credentials', 401),
    ]) {
      c.auth.signInWithPassword.mockResolvedValueOnce({ data: {}, error: err });
      results.push(await logIn({ email: 'a@b.co', password: 'x' }));
    }
    for (const r of results) expect(r).toEqual({ ok: false, messageKey: 'auth.error.credentials' });
  });

  it('never leaks the raw server text', async () => {
    c.auth.signInWithPassword.mockResolvedValueOnce({ data: {}, error: authError('invalid_credentials', 400) });
    const r = await logIn({ email: 'a@b.co', password: 'x' });
    expect(JSON.stringify(r)).not.toContain('raw server text');
  });

  it('maps an old weak password, 429, a server error and an unconfirmed email', async () => {
    const cases: Array<[ReturnType<typeof authError>, string]> = [
      [authError('weak_password', 422, 'AuthWeakPasswordError'), 'auth.error.weakPassword'],
      [authError('over_request_rate_limit', 429), 'auth.error.rateLimitedLogin'],
      [authError(undefined, 429), 'auth.error.rateLimitedLogin'],
      [authError(undefined, 500), 'auth.error.generic'],
      [authError('email_not_confirmed', 400), 'auth.error.unconfirmed.title'],
      [authError('captcha_failed', 400), 'auth.error.captcha'],
    ];
    for (const [err, key] of cases) {
      c.auth.signInWithPassword.mockResolvedValueOnce({ data: {}, error: err });
      expect(await logIn({ email: 'a@b.co', password: 'x' })).toEqual({ ok: false, messageKey: key });
    }
  });

  it('requires an email and a password before calling the server', async () => {
    expect(await logIn({ email: '', password: 'x' })).toEqual({ ok: false, messageKey: 'auth.error.email.required' });
    expect(await logIn({ email: 'a@b.co', password: '' })).toEqual({ ok: false, messageKey: 'auth.error.password.required' });
    expect(c.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it('reports offline', async () => {
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    c.auth.signInWithPassword.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await logIn({ email: 'a@b.co', password: 'x' })).toEqual({ ok: false, messageKey: 'auth.error.offline' });
    spy.mockRestore();
  });

  describe('super_admin authenticator step (role read from profiles)', () => {
    it('needsEnroll when a super_admin has no verified TOTP factor', async () => {
      setRole(c, 'super_admin');
      expect(await logIn({ email: 'a@b.co', password: 'x' })).toEqual({ ok: true, data: { needsMfa: false, needsEnroll: true } });
    });

    it('a verified phone or recovery-code factor does not count as TOTP', async () => {
      setRole(c, 'super_admin');
      c.auth.mfa.listFactors.mockResolvedValue({
        data: {
          all: [
            { id: 'p', factor_type: 'phone', status: 'verified' },
            { id: 'r', factor_type: 'recovery_code', status: 'verified' },
          ],
          totp: [],
        },
        error: null,
      });
      expect((await logIn({ email: 'a@b.co', password: 'x' }))).toEqual({ ok: true, data: { needsMfa: false, needsEnroll: true } });
    });

    it('needsMfa when a super_admin has a verified factor and the session is aal1', async () => {
      setRole(c, 'super_admin');
      c.auth.mfa.listFactors.mockResolvedValue({ data: { all: [verifiedTotp], totp: [verifiedTotp] }, error: null });
      c.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null });
      expect(await logIn({ email: 'a@b.co', password: 'x' })).toEqual({ ok: true, data: { needsMfa: true, needsEnroll: false } });
    });

    it('neither flag when the session is already aal2', async () => {
      setRole(c, 'super_admin');
      c.auth.mfa.listFactors.mockResolvedValue({ data: { all: [verifiedTotp], totp: [verifiedTotp] }, error: null });
      c.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null });
      expect(await logIn({ email: 'a@b.co', password: 'x' })).toEqual({ ok: true, data: { needsMfa: false, needsEnroll: false } });
    });

    it.each(['user', 'pro', 'host'])('no flags for the %s role, even with a verified factor', async (role) => {
      setRole(c, role);
      c.auth.mfa.listFactors.mockResolvedValue({ data: { all: [verifiedTotp], totp: [verifiedTotp] }, error: null });
      c.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null });
      expect(await logIn({ email: 'a@b.co', password: 'x' })).toEqual({ ok: true, data: { needsMfa: false, needsEnroll: false } });
    });

    it('reads the role from the profiles table, not from user_metadata or the token', async () => {
      await logIn({ email: 'a@b.co', password: 'x' });
      expect(c.from).toHaveBeenCalledWith('profiles');
      expect(c.profileQuery.select).toHaveBeenCalledWith('role, display_name, locale');
    });

    it('no flags (and no crash) when the profile cannot be read; the server guard still decides', async () => {
      c.profileRow.current = { data: null, error: { message: 'boom' } };
      expect(await logIn({ email: 'a@b.co', password: 'x' })).toEqual({ ok: true, data: { needsMfa: false, needsEnroll: false } });
    });
  });
});

describe('logOut', () => {
  it("'local' signs out this device only", async () => {
    sessionStorage.setItem('cc.next', '/x');
    expect(await logOut('local')).toEqual({ ok: true, data: undefined });
    expect(c.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(sessionStorage.getItem('cc.next')).toBeNull();
  });

  it("'global' signs out every device", async () => {
    await logOut('global');
    expect(c.auth.signOut).toHaveBeenCalledWith({ scope: 'global' });
  });

  it('local log out succeeds even if the server revoke fails (the local session is already gone)', async () => {
    c.auth.signOut.mockResolvedValueOnce({ error: authError(undefined, 0, 'AuthRetryableFetchError') });
    expect((await logOut('local')).ok).toBe(true);
    c.auth.signOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect((await logOut('local')).ok).toBe(true);
  });

  it('global log out offline says to connect, and does not claim success', async () => {
    c.auth.signOut.mockResolvedValueOnce({ error: authError(undefined, 0, 'AuthRetryableFetchError') });
    expect(await logOut('global')).toEqual({ ok: false, messageKey: 'auth.logoutAll.offline' });
    c.auth.signOut.mockResolvedValueOnce({ error: authError(undefined, 500) });
    expect(await logOut('global')).toEqual({ ok: false, messageKey: 'auth.error.generic' });
  });

  describe('sign-out cleanup (docs/06 B6 and W6)', () => {
    const seed = () => {
      sessionStorage.setItem('cc.next', '/x');
      sessionStorage.setItem('cc.recovery', '1');
      sessionStorage.setItem('cc.pendingEmail', 'ana@example.com');
      sessionStorage.setItem('cc.applyDraft', JSON.stringify({ legalName: 'Ana Perez', phone: '305-555-0100' }));
      localStorage.setItem('cc.pendingReset', JSON.stringify({ email: 'ana@example.com', at: Date.now() }));
      localStorage.setItem('cc.quoteDraft', 'keep');
    };
    const expectCleared = () => {
      for (const k of ['cc.next', 'cc.recovery', 'cc.pendingEmail', 'cc.applyDraft']) expect(sessionStorage.getItem(k)).toBeNull();
      expect(localStorage.getItem('cc.pendingReset')).toBeNull();
      expect(localStorage.getItem('cc.quoteDraft')).toBe('keep'); // the anonymous draft is not account data
    };

    it.each(['local', 'global'] as const)("'%s' clears pendingEmail, pendingReset, applyDraft and the app caches", async (scope) => {
      seed();
      expect(await logOut(scope)).toEqual({ ok: true, data: undefined });
      expectCleared();
      expect(pwa.clearAppCaches).toHaveBeenCalledTimes(1);
    });

    it('a local log out whose server revoke fails (error or throw) still clears everything', async () => {
      seed();
      c.auth.signOut.mockResolvedValueOnce({ error: authError(undefined, 0, 'AuthRetryableFetchError') });
      expect((await logOut('local')).ok).toBe(true);
      expectCleared();
      expect(pwa.clearAppCaches).toHaveBeenCalledTimes(1);
      seed();
      c.auth.signOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      expect((await logOut('local')).ok).toBe(true);
      expectCleared();
      expect(pwa.clearAppCaches).toHaveBeenCalledTimes(2);
    });

    it('a global log out that failed offline leaves the session, so it clears nothing', async () => {
      seed();
      c.auth.signOut.mockResolvedValueOnce({ error: authError(undefined, 0, 'AuthRetryableFetchError') });
      expect((await logOut('global')).ok).toBe(false);
      expect(sessionStorage.getItem('cc.pendingEmail')).toBe('ana@example.com');
      expect(sessionStorage.getItem('cc.applyDraft')).not.toBeNull();
      expect(localStorage.getItem('cc.pendingReset')).not.toBeNull();
      expect(pwa.clearAppCaches).not.toHaveBeenCalled();
    });

    it.each([
      ['rejects', () => pwa.clearAppCaches.mockRejectedValue(new Error('caches blocked'))],
      ['throws synchronously', () => pwa.clearAppCaches.mockImplementation(() => { throw new Error('boom'); })],
    ])('a cache clear that %s never blocks or fails the sign-out', async (_name, arrange) => {
      arrange();
      seed();
      expect(await logOut('local')).toEqual({ ok: true, data: undefined });
      expect(await logOut('global')).toEqual({ ok: true, data: undefined });
      expectCleared();
    });

    it('a cache clear that never finishes does not hold the sign-out', async () => {
      pwa.clearAppCaches.mockReturnValue(new Promise<void>(() => undefined));
      expect(await logOut('local')).toEqual({ ok: true, data: undefined });
    });
  });
});

describe('forgotPassword', () => {
  it('asks for a link to /auth/reset', async () => {
    expect(await forgotPassword(' a@b.co ')).toEqual({ ok: true, data: undefined });
    expect(c.auth.resetPasswordForEmail).toHaveBeenCalledWith('a@b.co', { redirectTo: `${window.location.origin}/auth/reset` });
  });

  it('answers the same whether or not the account exists, even on the per-user cooldown', async () => {
    c.auth.resetPasswordForEmail.mockResolvedValueOnce({ data: {}, error: authError('over_email_send_rate_limit', 429) });
    expect(await forgotPassword('a@b.co')).toEqual({ ok: true, data: undefined });
  });

  it('still reports an IP-level limit, a bad address and the network', async () => {
    c.auth.resetPasswordForEmail.mockResolvedValueOnce({ data: {}, error: authError('over_request_rate_limit', 429) });
    expect(await forgotPassword('a@b.co')).toEqual({ ok: false, messageKey: 'auth.error.rateLimitedEmail' });
    expect(await forgotPassword('')).toEqual({ ok: false, messageKey: 'auth.error.email.required' });
    expect(await forgotPassword('nope')).toEqual({ ok: false, messageKey: 'auth.error.email.invalid' });
  });
});

describe('resendConfirmation', () => {
  it('resends the sign-up email only', async () => {
    expect((await resendConfirmation('a@b.co')).ok).toBe(true);
    expect(c.auth.resend).toHaveBeenCalledWith({
      type: 'signup',
      email: 'a@b.co',
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
  });

  it('shows the email limit', async () => {
    c.auth.resend.mockResolvedValueOnce({ data: {}, error: authError('over_email_send_rate_limit', 429) });
    expect(await resendConfirmation('a@b.co')).toEqual({ ok: false, messageKey: 'auth.error.rateLimitedEmail' });
  });
});

describe('sign-up email code (6 to 10 digits, type signup only)', () => {
  it.each([
    ['123456', '123456'],
    ['12345678', '12345678'],
    ['1234567890', '1234567890'],
    ['1234 5678 90', '1234567890'],
    ['123-456', '123456'],
  ])('accepts %j', (raw, digits) => expect(normalizeEmailCode(raw)).toBe(digits));

  it.each(['', '12345', '12345678901', '12345a', 'abcdef', '１２３４５６'])('rejects %j', (raw) =>
    expect(normalizeEmailCode(raw)).toBeNull(),
  );

  it.each(['123456', '12345678', '1234567890'])('verifies a %s code with type signup', async (code) => {
    expect((await verifySignupCode('a@b.co', code)).ok).toBe(true);
    expect(c.auth.verifyOtp).toHaveBeenLastCalledWith({ email: 'a@b.co', token: code, type: 'signup' });
  });

  it('never calls the server for a code of the wrong length', async () => {
    for (const bad of ['12345', '12345678901']) {
      expect(await verifySignupCode('a@b.co', bad)).toEqual({ ok: false, messageKey: 'auth.checkEmail.code.invalid' });
    }
    expect(c.auth.verifyOtp).not.toHaveBeenCalled();
  });

  it('only ever uses the signup type', async () => {
    await verifySignupCode('a@b.co', '1234567890');
    for (const call of c.auth.verifyOtp.mock.calls) expect((call[0] as { type: string }).type).toBe('signup');
  });

  it('one message for a wrong or expired code, and a wait message on 429', async () => {
    c.auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: authError('otp_expired', 403) });
    expect(await verifySignupCode('a@b.co', '1234567890')).toEqual({ ok: false, messageKey: 'auth.checkEmail.code.invalid' });
    c.auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: authError(undefined, 400) });
    expect(await verifySignupCode('a@b.co', '1234567890')).toEqual({ ok: false, messageKey: 'auth.checkEmail.code.invalid' });
    c.auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: authError('over_request_rate_limit', 429) });
    expect(await verifySignupCode('a@b.co', '1234567890')).toEqual({ ok: false, messageKey: 'auth.checkEmail.code.locked' });
  });
});

describe('continueWithGoogle', () => {
  it('redirects back to /auth/callback with no extra scopes and no next in the URL', async () => {
    expect((await continueWithGoogle()).ok).toBe(true);
    expect(c.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/auth/callback` },
    });
    const opts = (c.auth.signInWithOAuth.mock.calls[0]![0] as { options: Record<string, unknown> }).options;
    expect(opts).not.toHaveProperty('scopes');
    expect(opts).not.toHaveProperty('queryParams');
  });

  it('reports a failure', async () => {
    c.auth.signInWithOAuth.mockResolvedValueOnce({ data: {}, error: authError(undefined, 400) });
    expect(await continueWithGoogle()).toEqual({ ok: false, messageKey: 'auth.error.googleFailed' });
  });
});

describe('getSessionUser, updateProfile', () => {
  it('returns the id and email of the local session, or null', async () => {
    expect(await getSessionUser()).toEqual({ id: 'u1', email: 'a@b.co' });
    c.auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null });
    expect(await getSessionUser()).toBeNull();
  });

  it('updateProfile writes only display_name and locale', async () => {
    const patches: unknown[] = [];
    c.profileQuery.update.mockImplementation(((p: unknown) => {
      patches.push(p);
      return { eq: () => ({ select: async () => ({ data: [{ id: 'u1' }], error: null }) }) };
    }) as never);
    expect((await updateProfile({ display_name: '  Ana ', locale: 'es', role: 'super_admin' } as never)).ok).toBe(true);
    expect(patches).toEqual([{ display_name: 'Ana', locale: 'es' }]);
  });

  it('a write blocked by RLS (200 with []) is a failure, not a success', async () => {
    c.updateResult.current = { data: [], error: null };
    expect((await updateProfile({ locale: 'en' })).ok).toBe(false);
  });
});

describe('onAuthChange', () => {
  function capture() {
    vi.useFakeTimers();
    const cb = vi.fn();
    const off = onAuthChange(cb);
    const handler = c.auth.onAuthStateChange.mock.calls[0]![0] as (e: string, s: unknown) => void;
    const fire = (e: string, id: string | null) => {
      handler(e, id ? { user: { id } } : null);
      vi.runAllTimers();
    };
    return { cb, off, fire };
  }

  it('does not call for the initial session, token refreshes, or SIGNED_IN for the same user (tab focus)', () => {
    const { cb, fire } = capture();
    fire('INITIAL_SESSION', 'u1');
    fire('SIGNED_IN', 'u1');
    fire('TOKEN_REFRESHED', 'u1');
    expect(cb).not.toHaveBeenCalled();
  });

  it('calls when a different user signs in, on sign-out and on user update', () => {
    const { cb, fire } = capture();
    fire('SIGNED_IN', 'u1');
    expect(cb).toHaveBeenCalledTimes(1);
    fire('SIGNED_IN', 'u2');
    expect(cb).toHaveBeenCalledTimes(2);
    fire('USER_UPDATED', 'u2');
    expect(cb).toHaveBeenCalledTimes(3);
    fire('SIGNED_OUT', null);
    expect(cb).toHaveBeenCalledTimes(4);
  });

  it('clears account state on SIGNED_OUT and defers the callback', () => {
    vi.useFakeTimers();
    sessionStorage.setItem('cc.next', '/x');
    const cb = vi.fn();
    onAuthChange(cb);
    const handler = c.auth.onAuthStateChange.mock.calls[0]![0] as (e: string, s: unknown) => void;
    handler('SIGNED_OUT', null);
    expect(sessionStorage.getItem('cc.next')).toBeNull();
    expect(cb).not.toHaveBeenCalled(); // deferred: supabase-js callbacks must not call back into the client
    vi.runAllTimers();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('on SIGNED_OUT clears account state in both stores and the app caches (also for another tab)', () => {
    vi.useFakeTimers();
    sessionStorage.setItem('cc.pendingEmail', 'ana@example.com');
    sessionStorage.setItem('cc.applyDraft', '{"legalName":"Ana Perez","phone":"305-555-0100"}');
    localStorage.setItem('cc.pendingReset', '{}');
    onAuthChange(vi.fn());
    const handler = c.auth.onAuthStateChange.mock.calls[0]![0] as (e: string, s: unknown) => void;
    handler('TOKEN_REFRESHED', { user: { id: 'u1' } });
    expect(pwa.clearAppCaches).not.toHaveBeenCalled();
    handler('SIGNED_OUT', null);
    expect(sessionStorage.getItem('cc.pendingEmail')).toBeNull();
    expect(sessionStorage.getItem('cc.applyDraft')).toBeNull();
    expect(localStorage.getItem('cc.pendingReset')).toBeNull();
    expect(pwa.clearAppCaches).toHaveBeenCalledTimes(1);
  });

  it('a failing cache clear on SIGNED_OUT does not stop the callback', () => {
    vi.useFakeTimers();
    pwa.clearAppCaches.mockRejectedValue(new Error('x'));
    const cb = vi.fn();
    onAuthChange(cb);
    (c.auth.onAuthStateChange.mock.calls[0]![0] as (e: string, s: unknown) => void)('SIGNED_OUT', null);
    vi.runAllTimers();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('returns an unsubscribe function', () => {
    const { off } = capture();
    const sub = (c.auth.onAuthStateChange.mock.results[0]!.value as { data: { subscription: { unsubscribe: () => void } } }).data.subscription;
    off();
    expect(sub.unsubscribe).toHaveBeenCalled();
  });
});

describe('when Supabase is not configured', () => {
  beforeEach(() => {
    h.client = null;
    h.configured = false;
  });
  const nc = { ok: false, messageKey: 'auth.notConfigured.body' };

  it('every flow answers auth.notConfigured.body', async () => {
    expect(await signUp({ email: 'a@b.co', password: strong, locale: 'en' })).toEqual(nc);
    expect(await logIn({ email: 'a@b.co', password: 'x' })).toEqual(nc);
    expect(await logOut('local')).toEqual(nc);
    expect(await logOut('global')).toEqual(nc);
    expect(await forgotPassword('a@b.co')).toEqual(nc);
    expect(await resendConfirmation('a@b.co')).toEqual(nc);
    expect(await verifySignupCode('a@b.co', '123456')).toEqual(nc);
    expect(await continueWithGoogle()).toEqual(nc);
    expect(await updateProfile({ locale: 'en' })).toEqual(nc);
  });

  it('reads return null and onAuthChange returns a harmless function', async () => {
    expect(await getSessionUser()).toBeNull();
    const off = onAuthChange(() => undefined);
    expect(() => off()).not.toThrow();
  });
});
