import { beforeEach, describe, expect, it } from 'vitest';
import { isSafeNext, saveNext, takeNext } from '../../../src/auth/next';

beforeEach(() => sessionStorage.clear());

const SAFE = ['/', '/account/', '/book?zip=33139&size=2', '/a/b#c'];
const UNSAFE = [
  '//evil.example',
  '//evil.example/path',
  '/\\evil.example',
  '\\\\evil.example',
  '/\\/evil.example',
  'https://evil.example/',
  'http://localhost:3000/x',
  'javascript:alert(1)',
  'data:text/html,<script>1</script>',
  'account',
  '',
  ' /account',
  '/\t/evil.example',
  '/\n/evil.example',
  '/\r/evil.example',
  '/ok\u0000',
  '/' + 'a'.repeat(3000),
];

describe('next path guard', () => {
  it.each(SAFE)('accepts %s', (p) => expect(isSafeNext(p)).toBe(true));
  it.each(UNSAFE)('rejects %j', (p) => expect(isSafeNext(p)).toBe(false));
  it('rejects non-strings', () => {
    expect(isSafeNext(undefined)).toBe(false);
    expect(isSafeNext(null)).toBe(false);
    expect(isSafeNext({})).toBe(false);
  });
});

describe('saveNext / takeNext', () => {
  it('stores a safe path under cc.next and returns it once', () => {
    saveNext('/account/');
    expect(sessionStorage.getItem('cc.next')).toBe('/account/');
    expect(takeNext()).toBe('/account/');
    expect(sessionStorage.getItem('cc.next')).toBeNull();
    expect(takeNext()).toBe('/');
  });

  it.each(UNSAFE)('does not store %j', (p) => {
    saveNext(p);
    expect(sessionStorage.getItem('cc.next')).toBeNull();
    expect(takeNext()).toBe('/');
  });

  it('a bad saved value does not overwrite an earlier safe one', () => {
    saveNext('/ok/');
    saveNext('//evil.example');
    expect(takeNext()).toBe('/');
  });

  it('re-validates on read: an off-site value planted in sessionStorage is refused and cleared', () => {
    sessionStorage.setItem('cc.next', 'https://evil.example/');
    expect(takeNext()).toBe('/');
    expect(sessionStorage.getItem('cc.next')).toBeNull();
    sessionStorage.setItem('cc.next', '//evil.example');
    expect(takeNext()).toBe('/');
  });

  it('defaults to / when nothing is stored', () => {
    expect(takeNext()).toBe('/');
  });
});
