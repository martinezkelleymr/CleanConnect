/** Result of every auth flow. `messageKey` is an i18n key from docs/specs/auth-flow.md §9 (never raw server text). */
export type AuthResult<T = void> = { ok: true; data: T } | { ok: false; messageKey: string };

export const NOT_CONFIGURED_KEY = 'auth.notConfigured.body';

/** messageKey returned by logIn when the password was right but the email is not confirmed yet (go to check-email). */
export const UNCONFIRMED_KEY = 'auth.error.unconfirmed.title';

export function ok(): AuthResult<void>;
export function ok<T>(data: T): AuthResult<T>;
export function ok<T>(data?: T): AuthResult<T | undefined> {
  return { ok: true, data };
}

export function fail(messageKey: string): { ok: false; messageKey: string } {
  return { ok: false, messageKey };
}

export const notConfigured = (): { ok: false; messageKey: string } => fail(NOT_CONFIGURED_KEY);

/**
 * supabase-js returns `redirectType` from exchangeCodeForSession at runtime ('recovery' after
 * resetPasswordForEmail) but its public type omits it, so it is read through this guard.
 */
export function redirectTypeOf(data: unknown): string | null {
  const v = (data as { redirectType?: unknown } | null | undefined)?.redirectType;
  return typeof v === 'string' ? v : null;
}
