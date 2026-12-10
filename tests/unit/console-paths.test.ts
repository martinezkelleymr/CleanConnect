// @vitest-environment node
// Path policy for propose_change and Approve (docs/04 section 3.6, docs/06 sections 12 and 19, llm-safety skill).
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  ALLOW_GLOBS, DENY_GLOBS, LIMITS, checkFiles, checkPath, checkReadPath, encodePathForUrl, toTreeEntries, PathPolicyError,
} from '../../netlify/functions/_lib/console/paths';
// @ts-expect-error plain .mjs module (the canonical knowledge copy)
import * as knowledge from '../../knowledge/agent-console-engineer/examples/02-path-policy.mjs';

const PROTECTED = 'path is protected';
const OUTSIDE = 'path is outside the allow-list';
const ROOT = resolve(__dirname, '..', '..');

// The lists written out again, so a change to the policy must be a change here too (row PP10).
// CL-3 (Argus): no .html, .htm, .xhtml, .svg or .xml under public/.
const PUBLIC_STATIC = 'public/**/*.{png,jpg,jpeg,gif,webp,avif,ico,woff,woff2,ttf,otf,webmanifest,txt}';
const PUBLIC_STATIC_W2_5 = 'public/**/*.{png,jpg,jpeg,gif,webp,avif,svg,ico,woff,woff2,ttf,otf,webmanifest,txt,xml}';
const CANONICAL_ALLOW = ['src/**', PUBLIC_STATIC, '/*.html', 'styles/**', 'docs/**', 'tests/**'];
// W2-3 / W2-5 (Argus, 2026-12-10): not yet in the knowledge copy; agent-builder syncs it, then this drift goes away.
const KNOWLEDGE_ALLOW_BEFORE_W2 = ['src/**', 'public/**', '/*.html', 'styles/**', 'docs/**', 'tests/**'];
const PENDING_KNOWLEDGE_DENY = ['src/pages/account.ts', '.claude', 'CLAUDE*.md', 'public/auth/**', 'public/console/**',
  'public/offline/**', 'public/account/**', 'public/pro/**'];
const CANONICAL_DENY: Record<string, string[]> = {
  '.github/**': ['.github/workflows/ci.yml', '.github/CODEOWNERS'],
  '.claude/**': ['.claude/agents/orchestrator.md', '.claude/skills/x/SKILL.md', '.claude/settings.json'],
  'knowledge/**': ['knowledge/qa-engineer/docs/a.md', 'knowledge/run-all.sh'],
  'CLAUDE.md': ['CLAUDE.md', 'src/CLAUDE.md', 'docs/CLAUDE.md'],
  'docs/decisions.md': ['docs/decisions.md'],
  'docs/adr/**': ['docs/adr/0007-auth.md'],
  '.env*': ['.env', '.env.local', 'src/.env.production', 'tests/.env.test'],
  'netlify.toml': ['netlify.toml', 'src/netlify.toml'],
  'netlify/**': ['netlify/functions/bookings-create.ts', 'netlify/functions/_lib/guard.ts', 'netlify/functions/_lib/console/paths.ts', 'netlify/edge-functions/a.ts'],
  '**/_headers': ['_headers', 'public/_headers', 'src/deep/_headers'],
  '**/_redirects': ['_redirects', 'public/_redirects', 'src/deep/_redirects'],
  'public/sw.js': ['public/sw.js'],
  'console.html': ['console.html', 'public/console.html'],
  'src/console/**': ['src/console/app.ts', 'src/console/deep/x.css'],
  'src/auth/**': ['src/auth/client.ts', 'src/auth/flows.ts', 'src/auth/deep/callback.ts'],
  'shared/**': ['shared/path-policy.ts'],
  'vite.config.*': ['vite.config.ts', 'vite.config.mjs', 'src/vite.config.js'],
  '*.config.{js,mjs,cjs,ts}': ['eslint.config.js', 'playwright.config.mjs', 'postcss.config.cjs', 'vitest.config.ts', 'src/app.config.js'],
  'tsconfig*.json': ['tsconfig.json', 'tsconfig.app.json', 'src/tsconfig.json'],
  'package.json': ['package.json', 'src/package.json', 'tests/package.json'],
  'package-lock.json': ['package-lock.json', 'src/package-lock.json'],
  'npm-shrinkwrap.json': ['npm-shrinkwrap.json'],
  'yarn.lock': ['yarn.lock', 'src/yarn.lock'],
  'pnpm-lock.yaml': ['pnpm-lock.yaml'],
  'scripts/**': ['scripts/build-agents-json.mjs', 'scripts/hash-console-password.mjs', 'scripts/deploy.sh'],
  'supabase/**': ['supabase/migrations/20261208_reviews.sql', 'supabase/tests/rls.test.sql', 'supabase/config.toml'],
  // O6 (lead, 2026-12-10)
  'docs/06-security.md': ['docs/06-security.md', 'Docs/06-Security.md'],
  // docs/06 section 19: T1/PP5, T2/PP2/PP3, T4, T3/PP6, Piper's offline page
  'auth/**': ['auth/reset/index.html', 'auth/login/index.html', 'auth/mfa/enroll/index.html'],
  'console/**': ['console/index.html'],
  'src/main.ts': ['src/main.ts'],
  'src/i18n/*.ts': ['src/i18n/index.ts', 'src/i18n/plural.ts'],
  'src/pages/_ui.ts': ['src/pages/_ui.ts'],
  'src/pages/shell.ts': ['src/pages/shell.ts', 'src/pages/Shell.ts'],
  'src/pages/{login,signup,forgot,reset,callback,check-email,mfa,mfa-enroll}.ts': [
    'src/pages/login.ts', 'src/pages/signup.ts', 'src/pages/forgot.ts', 'src/pages/reset.ts', 'src/pages/callback.ts',
    'src/pages/check-email.ts', 'src/pages/mfa.ts', 'src/pages/mfa-enroll.ts'],
  'src/pages/account.ts': ['src/pages/account.ts', 'SRC/Pages/Account.ts'],
  'public/**/*.{js,mjs,cjs}': ['public/sw2.js', 'public/a/b.mjs', 'public/x.cjs', 'public/deep/er/x.JS'],
  'src/pwa/**': ['src/pwa/register.ts', 'src/pwa/index.ts'],
  'offline/**': ['offline/index.html'],
  'public/.well-known/**': ['public/.well-known/assetlinks.json', 'public/.well-known/apple-app-site-association'],
  'tests/secret-scan.mjs': ['tests/secret-scan.mjs'],
  // CL-2: a bare .claude segment and CLAUDE*.md at any depth.
  '.claude': ['.claude', 'src/.claude/x.md', 'docs/a/.Claude/settings.json'],
  'CLAUDE*.md': ['CLAUDE.local.md', 'src/CLAUDE.local.md', 'docs/deep/Claude.md', 'tests/CLAUDE-notes.md'],
  // CL-3: public/ folders that shadow pages.
  'public/auth/**': ['public/auth/login/x.png'],
  'public/console/**': ['public/console/a.txt'],
  'public/offline/**': ['public/offline/x.png'],
  'public/account/**': ['public/account/a.png'],
  'public/pro/**': ['public/pro/a.webp'],
};

describe('console path policy: lists', () => {
  it('has exactly the canonical allow and deny lists', () => {
    expect([...ALLOW_GLOBS]).toEqual(CANONICAL_ALLOW);
    expect([...DENY_GLOBS].sort()).toEqual(Object.keys(CANONICAL_DENY).sort());
  });

  it('PP10: the knowledge copy is a subset; the only additions are the W2-3/W2-5 decisions (agent-builder syncs it)', () => {
    const kAllow = [...knowledge.ALLOW_GLOBS];
    const before = (pub: string) => ['src/**', pub, '/*.html', 'styles/**', 'docs/**', 'tests/**'];
    expect([CANONICAL_ALLOW, KNOWLEDGE_ALLOW_BEFORE_W2, before(PUBLIC_STATIC_W2_5)]).toContainEqual(kAllow);
    for (const g of knowledge.DENY_GLOBS as string[]) expect(DENY_GLOBS).toContain(g);
    const added = DENY_GLOBS.filter((g) => !(knowledge.DENY_GLOBS as string[]).includes(g));
    for (const g of added) expect(PENDING_KNOWLEDGE_DENY).toContain(g);
  });

  it('W2-5: public/ accepts only static file types', () => {
    for (const p of ['public/icons/icon-192.png', 'public/a.jpg', 'public/f/x.woff2', 'public/manifest.webmanifest', 'public/robots.txt',
      'public/favicon.ico']) expect(checkPath(p), p).toBeNull();
    for (const p of ['public/sitemap.xml', 'public/icons/icon.svg', 'public/a.htm', 'public/a.xhtml', 'public/page.html', 'public/data.json', 'public/a.wasm', 'public/x.css', 'public/noext', 'public/a.PNG', 'public/x.map'])
      expect(checkPath(p), p).toBe(OUTSIDE);
    expect(checkPath('public/js/app.js')).toBe(PROTECTED);
  });
});

describe('console path policy: checkPath', () => {
  it('allows ordinary app paths', () => {
    for (const p of ['src/pages/book.ts', 'src/pages/home.ts', 'src/booking/api.ts', 'public/icons/icon-192.png', 'index.html',
      '404.html', 'styles/glass.css', 'docs/notes.md', 'docs/05-testing-accessibility.md', 'tests/e2e/book.spec.ts',
      'src/i18n/en.json', 'src/i18n/es.json', 'public/manifest.webmanifest', 'public/robots.txt']) {
      expect(checkPath(p), p).toBeNull();
    }
  });

  for (const [glob, samples] of Object.entries(CANONICAL_DENY)) {
    it(`denies ${glob}`, () => {
      for (const p of samples) expect(checkPath(p), p).toBe(PROTECTED);
    });
  }

  it('docs/04 phase 4 exit test: these are refused at save and at commit', () => {
    for (const p of ['src/auth/client.ts', 'netlify/functions/x.ts', 'supabase/migrations/x.sql', 'docs/decisions.md', 'public/sw.js']) {
      expect(checkPath(p)).toBe(PROTECTED);
      expect(() => toTreeEntries([{ path: p, action: 'update', content: 'x' }])).toThrow(PathPolicyError);
    }
  });

  it('JSON string catalogs stay allowed; only the TypeScript in src/i18n is denied', () => {
    expect(checkPath('src/i18n/en.json')).toBeNull();
    expect(checkPath('src/i18n/README.md')).toBeNull();
    expect(checkPath('src/i18n/index.ts')).toBe(PROTECTED);
  });

  it('public/ scripts are denied at any depth, other public assets are not', () => {
    expect(checkPath('public/js/app.js')).toBe(PROTECTED);
    expect(checkPath('public/icons/a.png')).toBeNull();
    expect(checkPath('public/jsx.txt')).toBeNull();
  });

  it('everything outside the allow-list is rejected', () => {
    for (const p of ['README.md', 'LICENSE', 'index.js', 'lib/a.js', 'netlifyx/a.js', '.git/config', '.gitignore', 'C:/Windows/x',
      'srcx/a.js', 'src', 'Docs/a.md', 'SRC/a.js', 'index.htm', 'pages/x.html', 'account/index.html', 'book/index.html',
      'pros/index.html']) {
      expect(checkPath(p), p).toBe(OUTSIDE);
    }
  });

  it('case tricks cannot reach protected paths', () => {
    for (const p of ['.CLAUDE/agents/x.md', 'Claude.md', 'CLAUDE.MD', '.GitHub/workflows/ci.yml', 'Knowledge/a.md', 'NETLIFY.TOML',
      'Netlify/functions/a.ts', 'src/Console/app.js', 'SRC/CONSOLE/app.js', 'Public/SW.JS', 'Docs/Decisions.md', 'docs/ADR/1.md',
      '.ENV', 'Console.HTML', 'Package.JSON', 'SUPABASE/migrations/a.sql', 'Scripts/a.sh', 'Shared/a.ts', 'VITE.CONFIG.TS',
      'src/Auth/client.ts', 'SRC/MAIN.TS', 'Auth/login/index.html', 'src/PWA/register.ts', 'Tests/Secret-Scan.mjs']) {
      expect(checkPath(p), p).toBe(PROTECTED);
    }
    expect(checkPath('src/authors/list.ts')).toBeNull(); // the directory, not a name prefix
    expect(checkPath('.env.example')).toBe(PROTECTED); // writable never; readable via checkReadPath
  });

  it('rejects URL-encoded characters', () => {
    for (const p of ['%2e%2e/x', 'src/%2e%2e/.claude/a.md', 'src%2f..%2f.claude/a.md', 'src/%252e/a.js', 'src/a%00.js', '.cl%61ude/x.md']) {
      expect(checkPath(p), p).toBe('encoded characters');
    }
  });

  it('rejects traversal and empty segments', () => {
    for (const p of ['..', '../etc/passwd', 'src/..', 'src/../.claude/agents/x.md', 'src/./a.js', './src/a.js', 'src//a.js', 'src/a.js/']) {
      expect(checkPath(p), p).toBe('path traversal');
    }
  });

  it('rejects absolute paths, backslashes, control, invisible and bidi characters, ? and #', () => {
    for (const p of ['/src/a.js', 'src\\a.js', 'src/a\0.js', 'src/a\n.js', 'src/a\x7f.js', 'src/\uFF0E\uFF0E/.claude/x.md',
      '.claude./agents/x.md', 'src/a.js.', 'src/a\u200B.ts', 'src/\u202Egnp.ts', 'src/a\uFEFF.ts', 'src/a?.ts', 'src/a#b.ts',
      'src/a\uD800.ts']) {
      expect(checkPath(p), JSON.stringify(p)).toBe('absolute or malformed path');
    }
  });

  it('rejects invalid values and paths over 300 characters', () => {
    for (const p of [undefined, null, 42, {}, [], '']) expect(checkPath(p)).toBe('invalid path');
    expect(checkPath(`src/${'a'.repeat(297)}`)).toBe('invalid path');
    expect(checkPath(`src/${'a'.repeat(296)}`)).toBeNull();
  });
});

describe('console path policy: proposals', () => {
  it('limits files and bytes per proposal', () => {
    expect(checkFiles([{ path: 'src/a.ts', action: 'create', content: 'x' }])).toEqual([]);
    expect(checkFiles([])).toHaveLength(1);
    const many = Array.from({ length: 21 }, (_, i) => ({ path: `src/f${i}.ts`, action: 'create', content: 'x' }));
    expect(checkFiles(many)).toEqual(['1 to 20 files required']);
    expect(checkFiles(many.slice(0, 20))).toEqual([]);
    const two = [{ path: 'src/a.ts', action: 'create', content: 'x'.repeat(150_000) }, { path: 'src/b.ts', action: 'create', content: 'é'.repeat(25_001) }];
    expect(checkFiles(two)).toContain('proposal too large (200 KB limit)'); // bytes, not characters
    expect(LIMITS.maxProposalBytes).toBe(200_000);
  });

  it('rejects duplicates, binary or non-UTF-8 content, missing content, bad actions and renames', () => {
    const errs = checkFiles([
      { path: 'src/a.ts', action: 'update', content: 'x' }, { path: 'src/A.ts', action: 'update', content: 'y' },
      { path: 'src/bin.ts', action: 'create', content: 'a\0b' },
      { path: 'src/bad.ts', action: 'create', content: 'a\uD800b' },
      { path: 'src/none.ts', action: 'create' },
      { path: 'src/mv.ts', action: 'rename', content: '' },
      { path: 'src/del.ts', action: 'delete', content: 'not empty' },
    ]);
    expect(errs).toEqual(expect.arrayContaining([
      'src/A.ts: duplicate', 'src/bin.ts: binary or non-UTF-8 content', 'src/bad.ts: binary or non-UTF-8 content',
      'src/none.ts: content missing', 'src/mv.ts: action must be create, update or delete', 'src/del.ts: content must be empty for delete',
    ]));
  });

  it('PP9: tree entries are always mode 100644 blobs; deletes send sha null', () => {
    const entries = toTreeEntries([
      { path: 'src/a.ts', action: 'create', content: 'x' },
      { path: 'src/b.sh', action: 'create', content: '#!/bin/sh', ...({ mode: '100755' } as object) },
      { path: 'src/link', action: 'create', content: '../.claude/settings.json', ...({ mode: '120000', type: 'symlink' } as object) },
      { path: 'src/old.ts', action: 'delete', content: '' },
    ]);
    for (const e of entries) { expect(e.mode).toBe('100644'); expect(e.type).toBe('blob'); }
    expect(entries[3]).toEqual({ path: 'src/old.ts', mode: '100644', type: 'blob', sha: null });
  });
});

describe('read policy (row P6)', () => {
  it('reads the write allow-list plus migrations and .env.example, including write-denied app code', () => {
    for (const p of ['src/pages/book.ts', 'src/auth/client.ts', 'docs/06-security.md', 'supabase/migrations/001.sql', '.env.example', 'index.html']) {
      expect(checkReadPath(p), p).toBeNull();
    }
  });
  it('never reads secrets, dependencies, build output or git internals', () => {
    for (const p of ['.env', '.env.local', 'src/.env', 'node_modules/x/index.js', 'src/node_modules/a.js', 'dist/index.html', '.git/config',
      'supabase/config.toml', 'netlify/functions/x.ts', '.claude/agents/x.md']) {
      expect(checkReadPath(p), p).not.toBeNull();
    }
    expect(checkReadPath('src/a?.ts')).toBe('absolute or malformed path');
  });
  it('encodes each segment for the Contents API', () => {
    expect(encodePathForUrl('src/a b.ts')).toBe('src/a%20b.ts');
    expect(encodePathForUrl('src/ñ/x+y.ts')).toBe('src/%C3%B1/x%2By.ts');
  });
});

// T1/PP5 drift detector: every module the sign-in pages load must be denied (JSON catalogs and CSS excepted).
// The build-time module-graph check (Nell, PP4/PP5) is the real gate; this catches a new import in review.
function importClosure(entries: string[]): string[] {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length) {
    const rel = queue.pop() as string;
    if (seen.has(rel)) continue;
    seen.add(rel);
    const src = readFileSync(join(ROOT, rel), 'utf8');
    for (const m of src.matchAll(/(?:import|from)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const base = join(dirname(rel), m[1] as string);
      for (const c of [base, `${base}.ts`, `${base}/index.ts`]) {
        const full = join(ROOT, c);
        if (existsSync(full) && statSync(full).isFile()) { queue.push(c); break; }
      }
    }
  }
  return [...seen];
}

describe('T1: the sign-in pages import only denied code', () => {
  const entries = ['login', 'signup', 'forgot', 'reset', 'callback', 'check-email', 'mfa', 'mfa-enroll']
    .map((n) => `src/pages/${n}.ts`).filter((p) => existsSync(join(ROOT, p)));
  it.skipIf(entries.length === 0)('every TypeScript/JavaScript module in the graph is protected', () => {
    const modules = importClosure(entries).filter((p) => /\.(ts|js|mjs)$/.test(p));
    const open = modules.filter((p) => checkPath(p) !== PROTECTED);
    expect(open).toEqual([]);
  });
});
