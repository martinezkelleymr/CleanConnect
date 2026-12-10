import { describe, expect, it } from 'vitest';
import { checkPassword } from '../../../src/auth/password';

describe('checkPassword (12 characters, lower, upper, digit)', () => {
  it('accepts a password that meets every rule', () => {
    expect(checkPassword('Abcdefghij12')).toEqual({ ok: true, missing: [] });
    expect(checkPassword('correct Horse battery 9 staple')).toEqual({ ok: true, missing: [] });
  });

  it('rejects 11 characters', () => {
    expect(checkPassword('Abcdefghi12')).toEqual({ ok: false, missing: ['length'] });
  });

  it('rejects a missing uppercase letter', () => {
    expect(checkPassword('abcdefghij12')).toEqual({ ok: false, missing: ['upper'] });
  });

  it('rejects a missing lowercase letter', () => {
    expect(checkPassword('ABCDEFGHIJ12')).toEqual({ ok: false, missing: ['lower'] });
  });

  it('rejects a missing digit', () => {
    expect(checkPassword('Abcdefghijkl')).toEqual({ ok: false, missing: ['digit'] });
  });

  it('reports everything that is missing, in a stable order', () => {
    expect(checkPassword('')).toEqual({ ok: false, missing: ['length', 'lower', 'upper', 'digit'] });
    expect(checkPassword('12345678')).toEqual({ ok: false, missing: ['length', 'lower', 'upper'] });
  });

  it('does not count accented letters as a-z / A-Z (the server checks the ASCII sets)', () => {
    expect(checkPassword('éééééééééééé1É').missing).toEqual(['lower', 'upper']);
  });

  it('counts characters, not UTF-16 units (an emoji is one character)', () => {
    // 10 letters/digits + 2 emoji = 12 characters
    expect(checkPassword('Abcdefgh12😀😀').ok).toBe(true);
    // 9 + 2 emoji = 11 characters, although string.length is 13
    expect(checkPassword('Abcdefg12😀😀')).toEqual({ ok: false, missing: ['length'] });
  });
});
