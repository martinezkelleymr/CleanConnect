// Maps a Supabase Auth error to an i18n key from docs/specs/auth-flow.md §9.
// Server codes and messages are for this mapping only: they are never shown and never logged.
export type ErrorContext =
  | 'login'
  | 'signup'
  | 'email' // forgot, resend
  | 'code' // sign-up email code
  | 'oauth'
  | 'callback'
  | 'reset'
  | 'password' // updateUser while setting a password
  | 'mfa';

interface AuthErrorLike {
  name?: string;
  code?: string;
  status?: number;
  message?: string;
}

const isOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

function isNetworkError(e: AuthErrorLike): boolean {
  return (
    e.name === 'AuthRetryableFetchError' ||
    e.status === 0 ||
    e.message === 'Failed to fetch' ||
    e.message === 'Load failed' ||
    e.message === 'NetworkError when attempting to fetch resource.'
  );
}

export function mapAuthError(err: unknown, ctx: ErrorContext): string {
  const e = (err ?? {}) as AuthErrorLike;
  const code = e.code ?? '';
  const status = e.status ?? 0;

  if (isOffline()) return 'auth.error.offline';
  if (isNetworkError(e)) return 'auth.error.network';

  // Shared codes
  if (code === 'captcha_failed') return 'auth.error.captcha';
  if (code === 'same_password') return 'auth.error.samePassword';
  if (code === 'weak_password' || e.name === 'AuthWeakPasswordError') {
    return ctx === 'login' ? 'auth.error.weakPassword' : 'auth.error.password.rules';
  }
  if (code === 'email_address_invalid' || code === 'validation_failed') {
    if (ctx === 'signup' || ctx === 'email') return 'auth.error.email.invalid';
  }
  if (
    code === 'session_not_found' ||
    code === 'refresh_token_not_found' ||
    e.name === 'AuthSessionMissingError'
  ) {
    return ctx === 'reset' || ctx === 'password' ? 'auth.error.linkExpired.title' : 'auth.error.sessionEnded';
  }

  const rateLimited = code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit' || status === 429;
  if (rateLimited) {
    switch (ctx) {
      case 'login':
        return 'auth.error.rateLimitedLogin';
      case 'mfa':
        return 'auth.mfa.error.rateLimited';
      case 'code':
        return 'auth.checkEmail.code.locked';
      case 'reset':
      case 'password':
      case 'callback':
      case 'oauth':
        return 'auth.error.rateLimitedLogin';
      default:
        return 'auth.error.rateLimitedEmail';
    }
  }

  switch (ctx) {
    case 'login':
      if (code === 'email_not_confirmed') return 'auth.error.unconfirmed.title';
      // Missing account, wrong password and social-only account all look the same (no account hints, F16).
      if (code === 'invalid_credentials' || code === 'user_not_found' || (status >= 400 && status < 500)) {
        return 'auth.error.credentials';
      }
      return 'auth.error.generic';
    case 'code':
      if (status >= 500) return 'auth.error.generic';
      return 'auth.checkEmail.code.invalid'; // otp_expired, wrong code, wrong length: one message
    case 'mfa':
      if (code === 'mfa_challenge_expired') return 'auth.mfa.error.expired';
      if (code === 'mfa_verification_rejected') return 'auth.mfa.error.rateLimited';
      if (code === 'mfa_verification_failed') return 'auth.mfa.error.invalid';
      return 'auth.error.generic';
    case 'oauth':
      return 'auth.error.googleFailed';
    case 'callback':
    case 'reset': {
      if (code === 'otp_expired' || code === 'flow_state_expired') return 'auth.error.linkExpired.title';
      if (
        code === 'flow_state_not_found' ||
        code === 'bad_code_verifier' ||
        e.name === 'AuthPKCECodeVerifierMissingError'
      ) {
        return 'auth.error.sameDevice.title';
      }
      return status >= 500 ? 'auth.error.generic' : 'auth.error.linkExpired.title';
    }
    default:
      return 'auth.error.generic';
  }
}
