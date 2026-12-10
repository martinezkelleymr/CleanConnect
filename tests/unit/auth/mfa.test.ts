import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authError, h, reset, setRole, verifiedTotp, type FakeClient } from './helpers';

vi.mock('../../../src/auth/client', async () => {
  const { h } = await import('./helpers');
  return { getSupabase: () => h.client };
});
vi.mock('../../../src/auth/config', async () => {
  const { h } = await import('./helpers');
  return { isAuthConfigured: () => h.configured, SUPABASE_URL: 'https://x.test', SUPABASE_PUBLISHABLE_KEY: 'k' };
});

import { enrollTotp, getAal, getMfaRequirement, hasVerifiedTotp, verifyTotp } from '../../../src/auth/mfa';

let c: FakeClient;
beforeEach(() => {
  c = reset();
});
afterEach(() => vi.restoreAllMocks());

describe('getAal', () => {
  it('returns the current and next levels', async () => {
    c.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null });
    expect(await getAal()).toEqual({ current: 'aal1', next: 'aal2' });
  });

  it('narrows unknown values and errors to null', async () => {
    c.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValueOnce({ data: { currentLevel: 'aal9', nextLevel: null }, error: null });
    expect(await getAal()).toEqual({ current: null, next: null });
    c.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValueOnce({ data: null as never, error: authError(undefined, 500) });
    expect(await getAal()).toEqual({ current: null, next: null });
  });
});

describe('hasVerifiedTotp', () => {
  it('true only for a verified TOTP factor', async () => {
    c.auth.mfa.listFactors.mockResolvedValueOnce({ data: { all: [verifiedTotp], totp: [verifiedTotp] }, error: null });
    expect(await hasVerifiedTotp()).toBe(true);
    c.auth.mfa.listFactors.mockResolvedValueOnce({ data: { all: [], totp: [{ id: 'u', factor_type: 'totp', status: 'unverified' }] }, error: null });
    expect(await hasVerifiedTotp()).toBe(false);
    c.auth.mfa.listFactors.mockResolvedValueOnce({ data: { all: [], totp: [] }, error: authError(undefined, 500) });
    expect(await hasVerifiedTotp()).toBe(false);
  });
});

describe('getMfaRequirement', () => {
  it('none when signed out (no profile)', async () => {
    c.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    expect(await getMfaRequirement()).toEqual({ needsMfa: false, needsEnroll: false });
  });
});

describe('enrollTotp', () => {
  it('enrolls a TOTP factor named CleanConnect and returns an SVG QR, the secret, the uri and the factor id', async () => {
    const r = await enrollTotp();
    expect(c.auth.mfa.enroll).toHaveBeenCalledWith({ factorType: 'totp', friendlyName: 'CleanConnect' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.factorId).toBe('f-new');
    expect(r.data.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(r.data.uri.startsWith('otpauth://totp/')).toBe(true);
    expect(r.data.qrSvg.startsWith('<svg')).toBe(true);
    expect(r.data.qrSvg).not.toMatch(/<script|onload|onerror/i);
    expect(r.data.qrSvg).not.toContain(r.data.secret); // the QR is drawn, the secret is not text in it
  });

  it('removes an abandoned unverified factor first', async () => {
    c.auth.mfa.listFactors.mockResolvedValueOnce({
      data: { all: [{ id: 'old', factor_type: 'totp', status: 'unverified' }], totp: [] },
      error: null,
    });
    await enrollTotp();
    expect(c.auth.mfa.unenroll).toHaveBeenCalledWith({ factorId: 'old' });
    expect(c.auth.mfa.unenroll.mock.invocationCallOrder[0]).toBeLessThan(c.auth.mfa.enroll.mock.invocationCallOrder[0]!);
  });

  it('never unenrolls a verified factor, and does not enroll a second one', async () => {
    c.auth.mfa.listFactors.mockResolvedValueOnce({ data: { all: [verifiedTotp], totp: [verifiedTotp] }, error: null });
    expect(await enrollTotp()).toEqual({ ok: false, messageKey: 'auth.mfa.error.setupFailed' });
    expect(c.auth.mfa.unenroll).not.toHaveBeenCalled();
    expect(c.auth.mfa.enroll).not.toHaveBeenCalled();
  });

  it('reports a setup failure, a 429 and the network', async () => {
    c.auth.mfa.enroll.mockResolvedValueOnce({ data: null, error: authError(undefined, 500) });
    expect(await enrollTotp()).toEqual({ ok: false, messageKey: 'auth.mfa.error.setupFailed' });
    c.auth.mfa.enroll.mockResolvedValueOnce({ data: null, error: authError('over_request_rate_limit', 429) });
    expect(await enrollTotp()).toEqual({ ok: false, messageKey: 'auth.mfa.error.rateLimited' });
    c.auth.mfa.enroll.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await enrollTotp()).toEqual({ ok: false, messageKey: 'auth.error.network' });
  });

  it('never logs the secret', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    await enrollTotp();
    c.auth.mfa.enroll.mockResolvedValueOnce({ data: null, error: authError(undefined, 500) });
    await enrollTotp();
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain('JBSWY3DPEHPK3PXP');
  });
});

describe('verifyTotp (challenge, then verify)', () => {
  it('uses the given factor, makes a fresh challenge and verifies the code', async () => {
    expect(await verifyTotp('123 456', 'f-new')).toEqual({ ok: true, data: undefined });
    expect(c.auth.mfa.challenge).toHaveBeenCalledWith({ factorId: 'f-new' });
    expect(c.auth.mfa.verify).toHaveBeenCalledWith({ factorId: 'f-new', challengeId: 'ch1', code: '123456' });
  });

  it('without a factor id it uses the verified TOTP factor', async () => {
    c.auth.mfa.listFactors.mockResolvedValueOnce({ data: { all: [verifiedTotp], totp: [verifiedTotp] }, error: null });
    expect((await verifyTotp('123456')).ok).toBe(true);
    expect(c.auth.mfa.challenge).toHaveBeenCalledWith({ factorId: 'f1' });
  });

  it('no verified factor sends the person to set one up', async () => {
    expect(await verifyTotp('123456')).toEqual({ ok: false, messageKey: 'auth.mfa.error.setupFailed' });
    expect(c.auth.mfa.challenge).not.toHaveBeenCalled();
  });

  it.each(['', '12345', '1234567', '12345a', 'abcdef'])('rejects %j without a server call', async (code) => {
    expect(await verifyTotp(code, 'f1')).toEqual({ ok: false, messageKey: 'auth.mfa.error.invalid' });
    expect(c.auth.mfa.challenge).not.toHaveBeenCalled();
  });

  it('maps wrong code, expired challenge and rate limits', async () => {
    const cases: Array<[ReturnType<typeof authError>, string]> = [
      [authError('mfa_verification_failed', 400), 'auth.mfa.error.invalid'],
      [authError('mfa_challenge_expired', 422), 'auth.mfa.error.expired'],
      [authError('mfa_verification_rejected', 422), 'auth.mfa.error.rateLimited'],
      [authError('over_request_rate_limit', 429), 'auth.mfa.error.rateLimited'],
      [authError(undefined, 500), 'auth.error.generic'],
    ];
    for (const [err, key] of cases) {
      c.auth.mfa.verify.mockResolvedValueOnce({ data: {}, error: err });
      expect(await verifyTotp('123456', 'f1')).toEqual({ ok: false, messageKey: key });
    }
  });

  it('retry once: a second attempt makes a NEW challenge each time', async () => {
    c.auth.mfa.challenge.mockResolvedValueOnce({ data: { id: 'ch-a' }, error: null }).mockResolvedValueOnce({ data: { id: 'ch-b' }, error: null });
    c.auth.mfa.verify.mockResolvedValueOnce({ data: {}, error: authError('mfa_verification_failed', 400) });
    expect((await verifyTotp('111111', 'f1')).ok).toBe(false);
    expect((await verifyTotp('222222', 'f1')).ok).toBe(true);
    expect(c.auth.mfa.verify.mock.calls.map((x) => (x[0] as { challengeId: string }).challengeId)).toEqual(['ch-a', 'ch-b']);
  });

  it('a challenge failure (429) stops before verify', async () => {
    c.auth.mfa.challenge.mockResolvedValueOnce({ data: null as never, error: authError('over_request_rate_limit', 429) });
    expect(await verifyTotp('123456', 'f1')).toEqual({ ok: false, messageKey: 'auth.mfa.error.rateLimited' });
    expect(c.auth.mfa.verify).not.toHaveBeenCalled();
  });

  it('an ended session says to log in again', async () => {
    c.auth.mfa.challenge.mockResolvedValueOnce({ data: null as never, error: authError('session_not_found', 401) });
    expect(await verifyTotp('123456', 'f1')).toEqual({ ok: false, messageKey: 'auth.error.sessionEnded' });
  });

  it('not configured', async () => {
    h.configured = false;
    h.client = null;
    expect(await verifyTotp('123456')).toEqual({ ok: false, messageKey: 'auth.notConfigured.body' });
    expect(await enrollTotp()).toEqual({ ok: false, messageKey: 'auth.notConfigured.body' });
    expect(await getAal()).toEqual({ current: null, next: null });
    expect(await hasVerifiedTotp()).toBe(false);
  });
});

describe('role changes the requirement (role read fresh from profiles)', () => {
  it('a demoted super_admin is no longer asked', async () => {
    setRole(c, 'super_admin');
    expect((await getMfaRequirement()).needsEnroll).toBe(true);
    setRole(c, 'user');
    expect(await getMfaRequirement()).toEqual({ needsMfa: false, needsEnroll: false });
  });
});
