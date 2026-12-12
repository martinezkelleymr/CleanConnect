import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..', '..');
const authDir = join(root, 'src', 'auth');

function keysUsed(): string[] {
  const keys = new Set<string>();
  for (const f of readdirSync(authDir).filter((n) => n.endsWith('.ts'))) {
    const src = readFileSync(join(authDir, f), 'utf8');
    for (const m of src.matchAll(/'(auth\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)+)'/g)) keys.add(m[1]!);
  }
  return [...keys].sort();
}

describe('every messageKey src/auth can return exists in EN and ES', () => {
  const en = JSON.parse(readFileSync(join(root, 'src', 'i18n', 'en.json'), 'utf8')) as Record<string, string>;
  const es = JSON.parse(readFileSync(join(root, 'src', 'i18n', 'es.json'), 'utf8')) as Record<string, string>;
  const used = keysUsed();

  it('finds the keys', () => expect(used.length).toBeGreaterThan(20));

  it('no authenticator (MFA) strings remain: the step was removed on purpose', () => {
    const left = (c: Record<string, string>) => Object.keys(c).filter((k) => /^(auth|console)\.mfa\./.test(k));
    expect(left(en)).toEqual([]);
    expect(left(es)).toEqual([]);
    const consoleEn = JSON.parse(readFileSync(join(root, 'src', 'console', 'strings', 'en.json'), 'utf8')) as Record<string, string>;
    const consoleEs = JSON.parse(readFileSync(join(root, 'src', 'console', 'strings', 'es.json'), 'utf8')) as Record<string, string>;
    expect(left(consoleEn)).toEqual([]);
    expect(left(consoleEs)).toEqual([]);
  });

  it.each(used)('%s', (key) => {
    expect(en[key], `en.json is missing ${key}`).toBeTruthy();
    expect(es[key], `es.json is missing ${key}`).toBeTruthy();
  });
});
