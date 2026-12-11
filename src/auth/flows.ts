import type { AuthChangeEvent } from '@supabase/supabase-js';
import { getSupabase } from './client';
import { mapAuthError } from './errors';
import { getMfaRequirement } from './mfa';
import { checkPassword } from './password';
import { getProfile } from './profile';
import { clearAppCaches } from '../pwa';
import { fail, notConfigured, ok, type AuthResult } from './types';

export { getProfile };

type Locale = 'en' | 'es';

const origin = (): string => window.location.origin;
const normalizeEmail = (email: string): string => email.trim();

/** Light check only; the server is the authority. Returns an i18n key, or null when the email looks fine. */
function emailProblem(email: string): string | null {
  if (!email) return 'auth.error.email.required';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'auth.error.email.invalid';
  return null;
}

export async function signUp(input: {
  email: string;
  password: string;
  displayName?: string;
  locale: Locale;
}): Promise<AuthResult> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  const email = normalizeEmail(input.email);
  const problem = emailProblem(email);
  if (problem) return fail(problem);
  if (!checkPassword(input.password).ok) return fail('auth.error.password.rules');

  // Only display_name and locale go in metadata. NEVER a role: user_metadata is user-editable and the
  // signup trigger ignores it (roles live only in profiles.role, granted by the lead).
  // B10 contract with the trigger (private.handle_new_user): the key is exactly `display_name`. The trigger reads
  // `display_name` first, then `full_name` / `name` (Google sends those), capped at 80 characters.
  const data: Record<string, string> = { locale: input.locale === 'es' ? 'es' : 'en' };
  const name = input.displayName?.trim();
  if (name) data.display_name = name.slice(0, 80);

  try {
    const { error } = await supabase.auth.signUp({
      email,
      password: input.password,
      options: { emailRedirectTo: `${origin()}/auth/callback`, data },
    });
    if (error) {
      // Same screen for a new and an already-registered email (F16). The per-user email cooldown would
      // otherwise reveal that the address has an account.
      if (error.code === 'user_already_exists' || error.code === 'over_email_send_rate_limit') return ok();
      return fail(mapAuthError(error, 'signup'));
    }
    return ok();
  } catch (e) {
    return fail(mapAuthError(e, 'signup'));
  }
}

export async function logIn(input: {
  email: string;
  password: string;
}): Promise<AuthResult<{ needsMfa: boolean; needsEnroll: boolean }>> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  const email = normalizeEmail(input.email);
  if (!email) return fail('auth.error.email.required');
  if (!input.password) return fail('auth.error.password.required');
  try {
    const { error } = await supabase.auth.signInWithPassword({ email, password: input.password });
    if (error) return fail(mapAuthError(error, 'login'));
    return ok(await getMfaRequirement());
  } catch (e) {
    return fail(mapAuthError(e, 'login'));
  }
}

/**
 * 'local' ends this device only (the button). 'global' ends every device (Account > Security).
 * supabase-js removes the local session before it calls the server for 'local', so a local log out always
 * works offline; the server-side revoke of the refresh token is then best effort.
 */
export async function logOut(scope: 'local' | 'global'): Promise<AuthResult> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  try {
    const { error } = await supabase.auth.signOut({ scope });
    if (error) {
      if (scope === 'local') {
        // The local session is already gone, so the person is signed out: drop their data too (B6, W6).
        clearAccountData();
        return ok();
      }
      // A 'global' revoke that failed offline leaves the session in place: nothing is cleared, and the UI says so.
      return fail(
        mapAuthError(error, 'login') === 'auth.error.offline' || mapAuthError(error, 'login') === 'auth.error.network'
          ? 'auth.logoutAll.offline'
          : 'auth.error.generic',
      );
    }
    clearAccountData();
    return ok();
  } catch (e) {
    if (scope === 'local') {
      clearAccountData();
      return ok();
    }
    return fail(mapAuthError(e, 'login') === 'auth.error.offline' ? 'auth.logoutAll.offline' : 'auth.error.generic');
  }
}

/** Always the same answer for any address (the API does not reveal accounts either). */
export async function forgotPassword(email: string): Promise<AuthResult> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  const address = normalizeEmail(email);
  const problem = emailProblem(address);
  if (problem) return fail(problem);
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(address, {
      redirectTo: `${origin()}/auth/reset`,
    });
    // A per-user email cooldown would reveal that an account exists, so it looks like success.
    if (error && error.code !== 'over_email_send_rate_limit') return fail(mapAuthError(error, 'email'));
    return ok();
  } catch (e) {
    return fail(mapAuthError(e, 'email'));
  }
}

export async function resendConfirmation(email: string): Promise<AuthResult> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  const address = normalizeEmail(email);
  const problem = emailProblem(address);
  if (problem) return fail(problem);
  try {
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: address,
      options: { emailRedirectTo: `${origin()}/auth/callback` },
    });
    if (error) return fail(mapAuthError(error, 'email'));
    return ok();
  } catch (e) {
    return fail(mapAuthError(e, 'email'));
  }
}

/** The email code is accepted ONLY for sign-up confirmation, never recovery, magic link or email change. */
export const EMAIL_CODE_MIN = 6;
export const EMAIL_CODE_MAX = 10;

/** Strips spaces and dashes; returns the digits only if there are 6 to 10 of them (never hard-code 6). */
export function normalizeEmailCode(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, '');
  return /^[0-9]+$/.test(digits) && digits.length >= EMAIL_CODE_MIN && digits.length <= EMAIL_CODE_MAX
    ? digits
    : null;
}

export async function verifySignupCode(email: string, code: string): Promise<AuthResult> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  const token = normalizeEmailCode(code);
  if (!token) return fail('auth.checkEmail.code.invalid');
  const address = normalizeEmail(email);
  if (emailProblem(address)) return fail('auth.checkEmail.code.invalid');
  try {
    const { error } = await supabase.auth.verifyOtp({ email: address, token, type: 'signup' });
    if (error) return fail(mapAuthError(error, 'code'));
    return ok();
  } catch (e) {
    return fail(mapAuthError(e, 'code'));
  }
}

/** Full-page redirect to Google. No extra scopes, no Google tokens. `next` must be saved by the caller first. */
export async function continueWithGoogle(): Promise<AuthResult> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  try {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${origin()}/auth/callback` },
    });
    if (error) return fail(mapAuthError(error, 'oauth'));
    return ok();
  } catch (e) {
    return fail(mapAuthError(e, 'oauth'));
  }
}

/** The signed-in user from the local session. For the UI only: authorization is the server's job. */
export async function getSessionUser(): Promise<{ id: string; email: string } | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    const user = data.session?.user;
    return user ? { id: user.id, email: user.email ?? '' } : null;
  } catch {
    return null;
  }
}

/** Display name and language are the only editable profile fields (role is never writable, D7). */
export async function updateProfile(input: { display_name?: string | null; locale?: Locale }): Promise<AuthResult> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  const patch: { display_name?: string | null; locale?: Locale } = {};
  if (input.display_name !== undefined) patch.display_name = input.display_name?.trim().slice(0, 80) || null;
  if (input.locale !== undefined) patch.locale = input.locale === 'es' ? 'es' : 'en';
  try {
    const user = await getSessionUser();
    if (!user) return fail('auth.error.sessionEnded');
    const { data, error } = await supabase.from('profiles').update(patch).eq('id', user.id).select('id');
    if (error) return fail(mapAuthError(error, 'password'));
    // A write blocked by RLS answers 200 with [] : that is a failure, not a success.
    if (!data || data.length === 0) return fail('auth.error.generic');
    return ok();
  } catch (e) {
    return fail(mapAuthError(e, 'password'));
  }
}

const ACCOUNT_STATE_KEYS = ['cc.next', 'cc.recovery', 'cc.pendingEmail', 'cc.pendingReset', 'cc.applyDraft'];

/**
 * Drops what is tied to the account from this tab (B6): the saved `next`, the recovery flag, the prefilled
 * addresses and the pro application draft (cc.applyDraft: legal name and phone, docs/06 §22 Z3). cc.pendingEmail and
 * cc.applyDraft are in sessionStorage; cc.pendingReset may sit in localStorage (installed app), so both stores are
 * cleared. The anonymous quote draft is not touched.
 */
function clearAccountState(): void {
  for (const store of ['sessionStorage', 'localStorage'] as const) {
    try {
      for (const k of ACCOUNT_STATE_KEYS) window[store].removeItem(k);
    } catch {
      /* storage blocked: ignore */
    }
  }
}

/**
 * Sign-out cleanup (docs/06 B6, W6): account state plus the runtime caches. The cache clear is best effort and
 * never awaited, so a failure (or a hang) can never block or fail a sign-out.
 */
function clearAccountData(): void {
  clearAccountState();
  try {
    void Promise.resolve(clearAppCaches()).catch(() => undefined);
  } catch {
    /* ignore */
  }
}

/**
 * Calls cb when the signed-in person changes. SIGNED_IN also fires on tab focus, so it is compared with the
 * user id; token refreshes and the initial session do not call. Calls are deferred so cb may use supabase-js.
 * Returns an unsubscribe function.
 */
export function onAuthChange(cb: () => void): () => void {
  const supabase = getSupabase();
  if (!supabase) return () => undefined;
  let lastId: string | null | undefined;
  const { data } = supabase.auth.onAuthStateChange((event: AuthChangeEvent, session) => {
    const id = session?.user.id ?? null;
    const previous = lastId;
    lastId = id;
    let notify = false;
    switch (event) {
      case 'INITIAL_SESSION':
      case 'TOKEN_REFRESHED':
        break;
      case 'SIGNED_IN':
        notify = previous !== id;
        break;
      case 'SIGNED_OUT':
        clearAccountData();
        notify = true;
        break;
      default: // USER_UPDATED, PASSWORD_RECOVERY, MFA_CHALLENGE_VERIFIED
        notify = true;
    }
    if (notify) setTimeout(cb, 0);
  });
  return () => data.subscription.unsubscribe();
}
