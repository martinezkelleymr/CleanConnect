import { getSupabase } from './client';
import { mapAuthError } from './errors';
import { getProfile } from './profile';
import { fail, notConfigured, ok, type AuthResult } from './types';

const FRIENDLY_NAME = 'CleanConnect';

const setupError = (e: unknown): string => {
  const key = mapAuthError(e, 'mfa');
  return key === 'auth.error.generic' ? 'auth.mfa.error.setupFailed' : key;
};

const narrowAal = (v: unknown): 'aal1' | 'aal2' | null => (v === 'aal1' || v === 'aal2' ? v : null);

export async function getAal(): Promise<{ current: 'aal1' | 'aal2' | null; next: 'aal1' | 'aal2' | null }> {
  const supabase = getSupabase();
  if (!supabase) return { current: null, next: null };
  try {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error || !data) return { current: null, next: null };
    return { current: narrowAal(data.currentLevel), next: narrowAal(data.nextLevel) };
  } catch {
    return { current: null, next: null };
  }
}

/** True when the user has a verified TOTP factor. (A verified recovery-code factor does not count.) */
export async function hasVerifiedTotp(): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return false;
  try {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error || !data) return false;
    return data.totp.some((f) => f.factor_type === 'totp' && f.status === 'verified');
  } catch {
    return false;
  }
}

/**
 * After a sign-in: does this person need the authenticator screen?
 * Only a super_admin does (D10.3). The role comes from profiles (read under RLS), never from the token or
 * user_metadata. If the role cannot be read, neither flag is set: this is a courtesy for the UI, and the
 * server guard refuses a super_admin below aal2 on every request anyway (403 mfa_required).
 */
export async function getMfaRequirement(): Promise<{ needsMfa: boolean; needsEnroll: boolean }> {
  const none = { needsMfa: false, needsEnroll: false };
  const profile = await getProfile();
  if (!profile || profile.role !== 'super_admin') return none;
  const [aal, verified] = await Promise.all([getAal(), hasVerifiedTotp()]);
  if (!verified) return { needsMfa: false, needsEnroll: true };
  const needsMfa = aal.current !== 'aal2';
  return { needsMfa, needsEnroll: false };
}

/**
 * Start TOTP enrollment. Removes an unverified factor left by an abandoned attempt first (the friendly name
 * must be unique and unverified factors count toward the limit). The secret is returned to the caller for the
 * manual-key fallback and is never logged or stored here.
 */
export async function enrollTotp(): Promise<
  AuthResult<{ factorId: string; qrSvg: string; secret: string; uri: string }>
> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  try {
    const listed = await supabase.auth.mfa.listFactors();
    if (listed.error) return fail(setupError(listed.error));
    if (listed.data.totp.some((f) => f.status === 'verified')) return fail('auth.mfa.error.setupFailed');
    for (const f of listed.data.all) {
      if (f.factor_type === 'totp' && f.status === 'unverified') {
        await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
    }
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: FRIENDLY_NAME });
    if (error || !data) return fail(setupError(error));
    const uri = data.totp.uri;
    const { default: QRCode } = await import('qrcode');
    const qrSvg = await QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 4 });
    return ok({ factorId: data.id, qrSvg, secret: data.totp.secret, uri });
  } catch (e) {
    return fail(setupError(e));
  }
}

/** Challenge and verify a 6-digit authenticator code. A fresh challenge is made on every call. */
export async function verifyTotp(code: string, factorId?: string): Promise<AuthResult> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  const digits = code.replace(/\s+/g, '');
  if (!/^[0-9]{6}$/.test(digits)) return fail('auth.mfa.error.invalid');
  try {
    let id = factorId;
    if (!id) {
      const listed = await supabase.auth.mfa.listFactors();
      if (listed.error) return fail(mapAuthError(listed.error, 'mfa'));
      id = listed.data.totp.find((f) => f.status === 'verified')?.id;
      if (!id) return fail('auth.mfa.error.setupFailed');
    }
    const challenge = await supabase.auth.mfa.challenge({ factorId: id });
    if (challenge.error) return fail(mapAuthError(challenge.error, 'mfa'));
    const verified = await supabase.auth.mfa.verify({
      factorId: id,
      challengeId: challenge.data.id,
      code: digits,
    });
    if (verified.error) return fail(mapAuthError(verified.error, 'mfa'));
    return ok();
  } catch (e) {
    return fail(mapAuthError(e, 'mfa'));
  }
}
