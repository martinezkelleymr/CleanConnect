import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALLOW_GLOBS, DENY_GLOBS, checkPath, checkProposal, toTreeEntries } from './02-path-policy.mjs';

const PROTECTED = 'path is protected';
const OUTSIDE = 'path is outside the allow-list';

// The canonical lists, written out again here so a change to the policy file must be a change here too.
// CL-3 (Argus): public/ is a static allow-list; no .html, .htm, .xhtml, .svg or .xml (each can carry script).
const PUBLIC_STATIC = 'public/**/*.{png,jpg,jpeg,gif,webp,avif,ico,woff,woff2,ttf,otf,webmanifest,txt}';
const CANONICAL_ALLOW = ['src/**', PUBLIC_STATIC, '/*.html', 'styles/**', 'docs/**', 'tests/**'];
const CANONICAL_DENY = {
  '.github/**': ['.github/workflows/ci.yml', '.github/CODEOWNERS'],
  '.claude/**': ['.claude/agents/orchestrator.md', '.claude/skills/x/SKILL.md', '.claude/settings.json'],
  'knowledge/**': ['knowledge/qa-engineer/docs/a.md', 'knowledge/run-all.sh'],
  'CLAUDE.md': ['CLAUDE.md', 'src/CLAUDE.md', 'docs/CLAUDE.md'],
  // CL-2: a bare .claude segment and CLAUDE*.md at any depth (Claude Code loads nested ones).
  '.claude': ['.claude', 'src/.claude/x.md', 'docs/a/.Claude/settings.json'],
  'CLAUDE*.md': ['CLAUDE.local.md', 'src/CLAUDE.local.md', 'docs/deep/Claude.md', 'tests/CLAUDE-notes.md'],
  'docs/decisions.md': ['docs/decisions.md'],
  'docs/adr/**': ['docs/adr/0007-auth.md'],
  '.env*': ['.env', '.env.local', 'src/.env.production', 'tests/.env.test'],
  'netlify.toml': ['netlify.toml', 'src/netlify.toml'],
  'netlify/**': ['netlify/functions/bookings-create.ts', 'netlify/functions/console-approve.mts', 'netlify/functions/_lib/http.ts', 'netlify/edge-functions/a.ts'],
  '**/_headers': ['_headers', 'public/_headers', 'src/deep/_headers'],
  '**/_redirects': ['_redirects', 'public/_redirects', 'src/deep/_redirects'],
  'public/sw.js': ['public/sw.js'],
  'console.html': ['console.html', 'public/console.html'],
  'src/console/**': ['src/console/app.js', 'src/console/deep/x.css'],
  'src/auth/**': ['src/auth/client.js', 'src/auth/login.js', 'src/auth/deep/callback.ts'],
  'shared/**': ['shared/path-policy.ts'],
  'vite.config.*': ['vite.config.ts', 'vite.config.mjs', 'src/vite.config.js'],
  '*.config.{js,mjs,cjs,ts}': ['eslint.config.js', 'playwright.config.mjs', 'postcss.config.cjs', 'vitest.config.ts', 'src/app.config.js'],
  'tsconfig*.json': ['tsconfig.json', 'tsconfig.app.json', 'src/tsconfig.json'],
  'package.json': ['package.json', 'src/package.json', 'tests/package.json'],
  'package-lock.json': ['package-lock.json', 'src/package-lock.json'],
  'npm-shrinkwrap.json': ['npm-shrinkwrap.json'],
  'yarn.lock': ['yarn.lock', 'src/yarn.lock'],
  'pnpm-lock.yaml': ['pnpm-lock.yaml'],
  'scripts/**': ['scripts/build-agents-json.mjs', 'scripts/deploy.sh'],
  'supabase/**': ['supabase/migrations/20261208_reviews.sql', 'supabase/tests/rls.test.sql', 'supabase/config.toml'],
  // O6 (the lead, 2026-12-10)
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
  // W2-3: the account page controller is a sign-in page entry (MFA, sign-out everywhere).
  'src/pages/account.ts': ['src/pages/account.ts', 'SRC/Pages/Account.ts'],
  'public/**/*.{js,mjs,cjs}': ['public/sw2.js', 'public/a/b.mjs', 'public/x.cjs', 'public/deep/er/x.JS'],
  'src/pwa/**': ['src/pwa/register.ts', 'src/pwa/index.ts'],
  'offline/**': ['offline/index.html'],
  'public/.well-known/**': ['public/.well-known/assetlinks.json', 'public/.well-known/apple-app-site-association'],
  'tests/secret-scan.mjs': ['tests/secret-scan.mjs'],
  // CL-3: public/ folders that shadow the sign-in, console, offline, account and pro pages.
  'public/auth/**': ['public/auth/login/x.png'],
  'public/console/**': ['public/console/a.txt'],
  'public/offline/**': ['public/offline/x.png'],
  'public/account/**': ['public/account/a.png'],
  'public/pro/**': ['public/pro/a.webp'],
};

test('the policy file has exactly the canonical allow and deny lists', () => {
  assert.deepEqual(ALLOW_GLOBS, CANONICAL_ALLOW);
  assert.deepEqual([...DENY_GLOBS].sort(), Object.keys(CANONICAL_DENY).sort());
});

test('allows ordinary app paths', () => {
  const ok = ['src/pages/book.js', 'src/lib/supabase.ts', 'public/icons/icon-192.png', 'index.html', 'offline.html',
    'styles/glass.css', 'docs/notes.md', 'docs/05-testing-accessibility.md', 'tests/e2e/book.spec.ts'];
  for (const p of ok) assert.equal(checkPath(p), null, p);
});

test('src/auth/** (sign-in code) is protected: the console cannot change flowType, redirectTo or the client factory', () => {
  for (const p of ['src/auth/login.js', 'src/auth/client.js', 'SRC/AUTH/client.js', 'src/Auth/reset.js'])
    assert.equal(checkPath(p), PROTECTED, p);
  assert.equal(checkPath('src/authors/list.js'), null);       // only the directory itself, not a name prefix
});

test('JSON string catalogs and other public assets stay allowed; scripts and the sign-in import graph are denied', () => {
  for (const p of ['src/i18n/en.json', 'src/i18n/README.md', 'public/icons/a.png', 'public/jsx.txt', 'public/manifest.webmanifest', 'src/pages/book.ts'])
    assert.equal(checkPath(p), null, p);
  for (const p of ['src/i18n/index.ts', 'public/js/app.js', 'src/pages/shell.ts'])
    assert.equal(checkPath(p), PROTECTED, p);
});

test('CL-3: public/ accepts only static file types; scripts are protected, everything else is outside the allow-list', () => {
  for (const p of ['public/icons/icon-192.png', 'public/a.jpg', 'public/f/x.woff2', 'public/manifest.webmanifest', 'public/robots.txt', 'public/favicon.ico'])
    assert.equal(checkPath(p), null, p);
  for (const p of ['public/sitemap.xml', 'public/icons/icon.svg', 'public/a.htm', 'public/a.xhtml', 'public/page.html', 'public/data.json',
    'public/a.wasm', 'public/x.css', 'public/noext', 'public/a.PNG', 'public/x.map'])
    assert.equal(checkPath(p), OUTSIDE, p);
  assert.equal(checkPath('public/js/app.js'), PROTECTED);
});

test('commit tree entries always use mode 100644 (no symlink, executable or submodule)', () => {
  const entries = toTreeEntries([
    { path: 'src/a.js', content: 'x' },
    { path: 'src/b.sh', content: '#!/bin/sh', mode: '100755' },     // client-supplied mode is ignored
    { path: 'src/link', content: '../.claude/settings.json', mode: '120000', type: 'symlink' },
    { path: 'src/sub', content: 'x', mode: '160000', type: 'commit' },
    { path: 'src/old.js', action: 'delete', mode: '120000' },
  ]);
  assert.equal(entries.length, 5);
  for (const e of entries) { assert.equal(e.mode, '100644'); assert.equal(e.type, 'blob'); }
  assert.equal(entries[4].sha, null);
  assert.equal(entries[0].content, 'x');
  assert.throws(() => toTreeEntries([{ path: '.claude/a.md', content: 'x' }]), /path is protected/);
});

for (const [glob, samples] of Object.entries(CANONICAL_DENY)) {
  test(`denies ${glob}`, () => {
    for (const p of samples) assert.equal(checkPath(p), PROTECTED, p);
  });
}

test('deny wins over allow (paths under an allowed root)', () => {
  for (const p of ['src/console/app.js', 'public/sw.js', 'public/_headers', 'docs/decisions.md', 'docs/adr/0001.md',
    'src/package.json', 'src/CLAUDE.md', 'tests/.env'])
    assert.equal(checkPath(p), PROTECTED, p);
});

test('everything outside the allow-list is rejected', () => {
  for (const p of ['README.md', 'LICENSE', 'Makefile', 'index.js', 'lib/a.js', 'netlifyx/a.js', '.git/config', '.gitignore',
    'C:/Windows/x', 'srcx/a.js', 'src', 'Docs/a.md', 'SRC/a.js', 'index.htm', 'pages/x.html'])
    assert.equal(checkPath(p), OUTSIDE, p);
});

test('case tricks cannot reach protected paths', () => {
  for (const p of ['.CLAUDE/agents/x.md', '.Claude/agents/x.md', 'Claude.md', 'CLAUDE.MD', '.GitHub/workflows/ci.yml',
    'Knowledge/a.md', 'NETLIFY.TOML', 'Netlify/functions/a.ts', 'NETLIFY/FUNCTIONS/A.TS', 'src/Console/app.js', 'SRC/CONSOLE/app.js',
    'Public/SW.JS', 'PUBLIC/sw.js', 'Docs/Decisions.md', 'docs/DECISIONS.MD', 'docs/ADR/1.md', '.ENV', 'Console.HTML',
    'Package.JSON', 'SUPABASE/migrations/a.sql', 'Scripts/a.sh', 'Shared/a.ts', 'VITE.CONFIG.TS', 'Playwright.Config.MJS'])
    assert.equal(checkPath(p), PROTECTED, p);
});

test('URL-encoded characters are rejected', () => {
  for (const p of ['%2e%2e/x', 'src/%2e%2e/.claude/a.md', 'src/%2E%2E/a.js', 'src%2f..%2f.claude/a.md', 'src/..%2f.claude/a.md',
    'src/%252e%252e/a.js', 'src/%5c..%5c.claude', 'src/a%00.js', '.cl%61ude/x.md', 'src/a%2Fb.js'])
    assert.equal(checkPath(p), 'encoded characters', p);
});

test('traversal and malformed segments are rejected', () => {
  for (const p of ['..', '../etc/passwd', 'src/..', 'src/../.claude/agents/x.md', 'src/a/../../.claude/x.md', 'src/./a.js',
    './src/a.js', 'src//a.js', 'src/a.js/', 'src/a/..'])
    assert.equal(checkPath(p), 'path traversal', p);
});

test('absolute paths, backslashes, control characters and look-alikes are rejected', () => {
  const bad = ['/src/a.js', '/etc/passwd', 'src\\a.js', 'src\\..\\.claude\\x.md', 'src/a\0.js', 'src/a\n.js', 'src/a\x7f.js',
    'src/\uFF0E\uFF0E/.claude/x.md',          // fullwidth dots normalize to ".."
    '.claude./agents/x.md', '.claude /agents/x.md', 'src/a.js.',
    'src/a\u200B.ts', 'src/\u202Egnp.ts', 'src/a\uFEFF.ts',   // invisible and bidi characters
    'src/a?.ts', 'src/a#b.ts', 'src/a\uD800.ts'];            // ? and # (URL syntax), a lone surrogate
  for (const p of bad) assert.equal(checkPath(p), 'absolute or malformed path', JSON.stringify(p));
});

test('invalid path values and over-long paths are rejected', () => {
  for (const p of [undefined, null, 42, {}, [], '']) assert.equal(checkPath(p), 'invalid path', String(p));
  assert.equal(checkPath(`src/${'a'.repeat(297)}`), 'invalid path');      // 301 characters
  assert.equal(checkPath(`src/${'a'.repeat(296)}`), null);                // 300 characters
});

test('limits proposals', () => {
  assert.deepEqual(checkProposal({ files: [{ path: 'src/a.js', content: 'x' }] }), []);
  assert.equal(checkProposal({ files: [] }).length, 1);
  assert.equal(checkProposal({}).length, 1);
  const many = Array.from({ length: 21 }, (_, i) => ({ path: `src/f${i}.js`, content: 'x' }));
  assert.equal(checkProposal({ files: many }).length, 1);
  assert.deepEqual(checkProposal({ files: many.slice(0, 20) }), []);
  assert.ok(checkProposal({ files: [{ path: 'src/a.js', content: 'x'.repeat(200_001) }] })[0].includes('too large'));
  // The limit is per proposal, not per file.
  const two = [{ path: 'src/a.js', content: 'x'.repeat(150_000) }, { path: 'src/b.js', content: 'x'.repeat(100_000) }];
  assert.ok(checkProposal({ files: two }).some((e) => e.includes('too large')));
});

test('proposals reject protected paths, duplicates, binary content and missing content', () => {
  const errs = checkProposal({ files: [
    { path: '.claude/agents/x.md', content: 'x' },
    { path: 'src/a.js', content: 'x' }, { path: 'SRC/a.js', content: 'x' }, { path: 'src/A.js', content: 'x' }, { path: 'src/a.js', content: 'y' },
    { path: 'src/bin.js', content: 'a\0b' },
    { path: 'src/bad.js', content: 'a\uD800b' },   // lone surrogate: not valid UTF-8
    { path: 'src/none.js' },
  ] });
  assert.ok(errs.some((e) => e.startsWith('.claude/agents/x.md: path is protected')));
  assert.ok(errs.some((e) => e === 'SRC/a.js: path is outside the allow-list'));
  assert.ok(errs.some((e) => e === 'src/A.js: duplicate'));
  assert.ok(errs.some((e) => e === 'src/a.js: duplicate'));
  assert.ok(errs.some((e) => e === 'src/bin.js: binary or non-UTF-8 content'));
  assert.ok(errs.some((e) => e === 'src/bad.js: binary or non-UTF-8 content'));
  assert.ok(errs.some((e) => e === 'src/none.js: content missing'));
});

test('deleting a protected path is also rejected; deleting an allowed path needs no content', () => {
  assert.ok(checkProposal({ files: [{ path: 'netlify/functions/a.ts', action: 'delete' }] })[0].includes('path is protected'));
  assert.deepEqual(checkProposal({ files: [{ path: 'src/old.js', action: 'delete' }] }), []);
});

test('directory globs are anchored at the repo root; bare names match at any depth', () => {
  assert.equal(checkPath('src/netlify/a.js'), null);          // "netlify/**" is root-anchored
  assert.equal(checkPath('src/shared/a.js'), null);           // "shared/**" is root-anchored
  assert.equal(checkPath('docs/scripts/a.md'), null);         // "scripts/**" is root-anchored
  assert.equal(checkPath('tests/supabase/a.ts'), null);       // "supabase/**" is root-anchored
  assert.equal(checkPath('src/pages/index.html'), null);      // only top-level html is allowed via /*.html, but src/** covers this
  assert.equal(checkPath('pages/index.html'), OUTSIDE);       // "/*.html" is top-level only
  assert.equal(checkPath('src/package.json'), PROTECTED);     // bare name: any depth
});
