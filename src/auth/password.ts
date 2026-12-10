export type PasswordMissing = 'length' | 'lower' | 'upper' | 'digit';

export const PASSWORD_MIN_LENGTH = 12;

/**
 * The CleanConnect password rule (D10.1, D10.5): 12 or more characters with a lowercase letter, an uppercase
 * letter and a digit. The classes are the ASCII sets the Auth server checks
 * (password_required_characters = a-z : A-Z : 0-9), so the form never accepts what the server would refuse.
 * Length counts characters (code points), the stricter way to count.
 */
export function checkPassword(pw: string): { ok: boolean; missing: PasswordMissing[] } {
  const missing: PasswordMissing[] = [];
  if (Array.from(pw).length < PASSWORD_MIN_LENGTH) missing.push('length');
  if (!/[a-z]/.test(pw)) missing.push('lower');
  if (!/[A-Z]/.test(pw)) missing.push('upper');
  if (!/[0-9]/.test(pw)) missing.push('digit');
  return { ok: missing.length === 0, missing };
}
