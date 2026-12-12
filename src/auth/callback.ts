import { getSupabase } from './client';
import { isAuthConfigured } from './config';
import { mapAuthError } from './errors';
import { takeNext } from './next';
import { fail, notConfigured, ok, redirectTypeOf, type AuthResult } from './types';

const inflight = new Map<string, Promise<AuthResult<{ redirectTo: string }>>>();

/** Reads error details from the query and from the fragment (Supabase puts them in the fragment). */
function readUrlParams(): { code: string | null; error: string | null; errorCode: string | null } {
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const get = (k: string) => query.get(k) ?? hash.get(k);
  return { code: query.get('code'), error: get('error'), errorCode: get('error_code') };
}

function stripUrl(): void {
  window.history.replaceState(window.history.state, '', window.location.pathname);
}

/**
 * /auth/callback: email confirmation and Google sign-in ONLY (never recovery).
 * Reads the code, removes the query from the address bar at once, exchanges it, then returns the validated
 * `next` from sessionStorage (never from the URL). There is no authenticator step: a signed-in person goes
 * straight to `next`, whatever their role or Supabase assurance level.
 */
export function handleCallback(): Promise<AuthResult<{ redirectTo: string }>> {
  const { code, error, errorCode } = readUrlParams();
  const hadParams = Boolean(code || error || errorCode || window.location.search || window.location.hash);
  if (hadParams) stripUrl();

  if (!isAuthConfigured()) return Promise.resolve(notConfigured());

  if (error || errorCode) {
    if (errorCode === 'otp_expired') return Promise.resolve(fail('auth.error.linkExpired.title'));
    return Promise.resolve(fail(error === 'access_denied' ? 'auth.error.googleCancelled' : 'auth.error.googleFailed'));
  }

  const key = code ?? '';
  const pending = inflight.get(key);
  if (pending) return pending; // a second call must not use the single-use code again
  const run = exchange(code);
  inflight.set(key, run);
  return run;
}

async function exchange(code: string | null): Promise<AuthResult<{ redirectTo: string }>> {
  const supabase = getSupabase();
  if (!supabase) return notConfigured();
  try {
    if (!code) {
      // A reload after a good exchange: the session is already there.
      const { data } = await supabase.auth.getSession();
      if (!data.session) return fail('auth.error.linkExpired.title');
    } else {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        return fail(mapAuthError(error, 'callback'));
      }
      if (redirectTypeOf(data) === 'recovery') {
        // A recovery link belongs to /auth/reset only. Do not keep this session.
        await supabase.auth.signOut({ scope: 'local' });
        return fail('auth.error.linkExpired.title');
      }
    }
    return ok({ redirectTo: takeNext() });
  } catch (e) {
    return fail(mapAuthError(e, 'callback'));
  }
}
