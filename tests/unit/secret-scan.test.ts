import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  'rk_test_': 'rk_' + 'test_' + rep('a', 24),
  'gho_': 'gho_' + rep('a', 36),
  'ghu_': 'ghu_' + rep('a', 36),
  'ghs_': 'ghs_' + rep('a', 36),
  'ghr_': 'ghr_' + rep('a', 36),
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
    for (const p of ['sb_secret_', 'sk-ant-', 'ghp_', 'whsec_', 'sbp_', 'rk_live_', 'rk_test_', 'sk_live_', 'github_pat_', 'gho_', 'ghu_', 'ghs_', 'ghr_']) {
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

describe('secret-scan B7 shapes: detect, and no false positive on normal code', () => {
  it('a token is found in the middle of a line, after = or Bearer', () => {
    for (const k of ['gho_', 'ghu_', 'ghs_', 'ghr_', 'rk_test_']) {
      expect(scanText('src/a.ts', `fetch(u, { headers: { Authorization: 'Bearer ${shapes[k]}' } })`).length, k).toBeGreaterThan(0);
      expect(scanText('src/a.ts', `TOKEN=${shapes[k]}`).length, k).toBeGreaterThan(0);
    }
  });
  it('real-length GitHub tokens (36 characters after the prefix) are found', () => {
    for (const p of ['gho_', 'ghu_', 'ghs_', 'ghr_']) {
      expect(scanText('tests/e2e/x.ts', p + rep('Z9', 18)).length, p).toBe(1);
    }
  });
  it('a value shape is never allow-listed in docs, knowledge or .claude', () => {
    for (const k of ['gho_', 'ghu_', 'ghs_', 'ghr_', 'rk_test_']) {
      for (const f of ['docs/a.md', 'knowledge/a/b.md', '.claude/skills/x/SKILL.md']) {
        expect(scanText(f, shapes[k]).length, `${k} in ${f}`).toBeGreaterThan(0);
      }
    }
  });
  it('short fixture-style values stay below the length rule', () => {
    expect(scanText('tests/a.ts', 'const k = "rk_' + 'test_fixture";')).toEqual([]);
    expect(scanText('tests/a.ts', 'const t = "gho_' + 'fixture";')).toEqual([]);
    expect(scanText('tests/a.ts', 'const t = "ghs_' + 'fixture_token_value";')).toEqual([]);
  });
  it('ordinary identifiers and prose do not match', () => {
    const clean = [
      'const ghost_value = 1;',
      'const highs_and_lows_summary_by_month_for_every_region = [];', // underscores after the prefix are not token characters
      'const nights_' + rep('a', 3) + ' = 2;',
      'function rightsholders_list() {}',
      'const thighs_' + rep('a', 40) + ' = 1;', // letters before "ghs_" (a longer identifier), 40 alnum after
      'const flights_' + rep('a', 40) + ' = 1;',
      'import { rk_test_helper } from "./helper";',
      'const GHO = "gho";',
      '// gho_ ghu_ ghs_ ghr_ are the GitHub token prefixes; rk_test_ is a Stripe test key prefix',
      "describe('rk_test_ restricted key shape', () => {});",
      'const rk_test_mode = true;',
    ];
    for (const line of clean) expect(scanText('src/a.ts', line), line).toEqual([]);
  });
  it('the scan rules carry no literal forbidden value of their own', () => {
    expect(scanText('tests/secret-scan.mjs', readFileSync(join(process.cwd(), 'tests/secret-scan.mjs'), 'utf8'))).toEqual([]);
    expect(scanText('tests/unit/secret-scan.test.ts', readFileSync(join(process.cwd(), 'tests/unit/secret-scan.test.ts'), 'utf8'))).toEqual([]);
  });
});
