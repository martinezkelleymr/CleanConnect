import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs module
import { scanText } from '../secret-scan.mjs';

// Values are assembled at run time so this file itself never contains a secret shape.
const rep = (c: string, n: number) => c.repeat(n);
const shapes: Record<string, string> = {
  'sb_secret_': 'sb_secret_' + rep('a', 24),
  'sbp_': 'sbp_' + rep('a', 40),
  'sk-ant-': 'sk-ant-' + rep('a', 30),
  'github_pat_': 'github_pat_' + rep('A', 30),
  'ghp_': 'ghp_' + rep('a', 36),
  'sk_live_': 'sk_' + 'live_' + rep('a', 24),
  'sk_test_': 'sk_' + 'test_' + rep('a', 24),
  'rk_live_': 'rk_' + 'live_' + rep('a', 24),
  'whsec_': 'whsec_' + rep('a', 32),
  'pem': '-----BEGIN ' + 'RSA PRIVATE KEY-----',
  'jwt': ['eyJ' + rep('a', 12), 'eyJ' + rep('b', 12), rep('c', 20)].join('.'),
};
const NAME = 'SUPABASE_' + 'SECRET_KEY';

describe('secret-scan value shapes', () => {
  for (const [k, v] of Object.entries(shapes)) {
    for (const where of ['netlify/functions/x.ts', 'docs/03-architecture.md', 'knowledge/a/b.md', '.claude/agents/x.md', 'dist/assets/a.js']) {
      it(`${k} fails in ${where}`, () => {
        expect(scanText(where, `const x = "${v}";`).length).toBeGreaterThan(0);
      });
    }
  }
  it('bare prefixes in prose do not trip the value rules', () => {
    for (const p of ['sb_secret_', 'sk-ant-', 'ghp_', 'whsec_', 'sbp_', 'rk_live_', 'sk_live_', 'github_pat_']) {
      expect(scanText('docs/x.md', `Never commit a value that starts with ${p} or similar.`)).toEqual([]);
    }
  });
});

describe('secret-scan forbidden name (D6)', () => {
  it('fails in netlify/**', () => expect(scanText('netlify/functions/a.ts', `process.env.${NAME}`).length).toBe(1));
  it('fails in src, tests, scripts, dist, netlify.toml', () => {
    for (const f of ['src/a.ts', 'tests/e2e/a.ts', 'scripts/a.mjs', 'dist/a.js', 'netlify.toml', 'README.md']) {
      expect(scanText(f, NAME).length, f).toBe(1);
    }
  });
  it('also catches the service-role name', () => {
    expect(scanText('src/a.ts', 'SUPABASE_SERVICE_' + 'ROLE_KEY').length).toBe(1);
  });
  it('passes in the allow-list', () => {
    for (const f of ['docs/a.md', 'docs/adr/0001.md', '.claude/agents/a.md', 'knowledge/x/y.md', 'CLAUDE.md']) {
      expect(scanText(f, NAME), f).toEqual([]);
    }
  });
  it('.env.example: comments pass, assignments fail', () => {
    expect(scanText('.env.example', `# never set ${NAME}`)).toEqual([]);
    expect(scanText('.env.example', `${NAME}=`).length).toBe(1);
  });
  it('a value shape is never allow-listed, even in docs', () => {
    expect(scanText('docs/a.md', shapes['sb_secret_']).length).toBeGreaterThan(0);
  });
});
