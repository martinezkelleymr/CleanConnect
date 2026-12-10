import { getSupabase } from './client';
import { isAuthConfigured } from './config';
import { mapAuthError } from './errors';
import { checkPassword } from './password';
import { fail, notConfigured, ok, redirectTypeOf, type AuthResult } from './types';

// 'pending' = recovery link exchanged, password not yet changed.
// 'changed' = password changed, signing out the other sessions still to do (so a retry can finish it).
const KEY = 'cc.recovery';

const getState = (): string | null => {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
};
const setState = (v: string | null): void => {
  try {
    if (v === null) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, v);
  } catch {
    /* ignore */
  }
};

/**
 * /auth/reset: exchange the recovery code (PKCE link only, never a typed code) and remove it from the address
 * bar. Only a recovery link starts a reset: a code from any other flow is refused and its session dropped.
 */
export async function beginReset(): Promise<AuthResult> {
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const code = query.get('code');
  const errorCode = query.get('error_code') ?? hash.get('error_code');
  const hadParams = Boolean(window.location.search || window.location.hash);
  if (hadParams) window.history.replaceState(window.history.state, '', window.location.pathname);

  if (!isAuthConfigured()) return notConfigured();
  const supabase = getSupabase();
  if (!supabase) return notConfigured();

  if (errorCode || query.get('error') || hash.get('error')) {
    return fail('auth.error.linkExpired.title');
  }
  try {
    if (!code) {
      // A reload after the exchange: allowed only if this tab already completed a recovery exchange.
      const { data } = await supabase.auth.getSession();
      return data.session && getState() ? ok() : fail('auth.error.linkExpired.title');
    }
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return fail(mapAuthError(error, 'reset'));
    if (redirectTypeOf(data) !== 'recovery') {
      await supabase.auth.signOut({ scope: 'local' });
      setState(null);
      return fail('auth.error.linkExpired.title');
    }
    setState('pending');
    return ok();
  } catch (e) {
    return fail(mapAuthError(e, 'reset'));
  }
}

/** Saves the new password, then signs out every OTHER session (the reason a reset exists). */
export async function setNewPassword(pw: string): Promise<AuthResult> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  const state = getState();
  if (!state) return fail('auth.error.linkExpired.title'); // not in a recovery session
  try {
    if (state === 'pending') {
      if (!checkPassword(pw).ok) return fail('auth.error.password.rules');
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) return fail(mapAuthError(error, 'password'));
      setState('changed');
    }
    const out = await supabase.auth.signOut({ scope: 'others' });
    if (out.error) return fail('auth.error.generic'); // retry only repeats this step, the password is saved
    setState(null);
    return ok();
  } catch (e) {
    return fail(mapAuthError(e, 'password'));
  }
}
