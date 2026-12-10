// @vitest-environment node
// Unit tests for the build scripts owned by Nell: stamp-sw, build-headers and check-module-graph.
// Every case builds a fixture tree in a temp folder; no test reads or writes the real dist/ or src/.
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-ignore plain .mjs script, no declaration file
import * as stamp from '../../scripts/stamp-sw.mjs';
// @ts-ignore plain .mjs script, no declaration file
import * as graph from '../../scripts/check-module-graph.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = resolve(HERE, '../../scripts');
const temps: string[] = [];

afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

type Files = Record<string, string | null>;

function makeTree(files: Files): string {
  const root = mkdtempSync(join(tmpdir(), 'cc-build-checks-'));
  temps.push(root);
  for (const [rel, text] of Object.entries(files)) {
    if (text === null) continue;
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text, 'utf8');
  }
  return root;
}

const PAGE_ENTRIES = ['login', 'signup', 'forgot', 'reset', 'callback', 'check-email', 'mfa', 'mfa-enroll', 'account'];

// A clean fixture: every check passes. A test overrides or removes one file (null) to break exactly one rule.
const BASE: Files = {
  'src/main.ts': 'export const main = 1;\n',
  'src/i18n/index.ts': 'export const t = (k: string) => k;\n',
  'src/i18n/en.json': '{"a":"b"}\n',
  'src/pwa/register.ts': "export function reg() {\n  navigator.serviceWorker\n    .register('/sw.js');\n}\n",
  'src/pwa/pwa.css': 'body { color: black; }\n',
  'src/console/index.ts': "import { t } from '../i18n/index';\nimport '../pwa/pwa.css';\nexport const c = t('x');\n",
  'public/robots.txt': 'User-agent: *\n',
  'public/sw.js': "const BUILD_ID = 'abc123';\nself.addEventListener('fetch', () => {});\n",
  'dist/sw.js': "const BUILD_ID = 'abc123';\nself.addEventListener('fetch', () => {});\n",
  'dist/assets/index-x.js': "navigator.serviceWorker.register('/sw.js');\n",
  'dist/_headers':
    "/*\n  Content-Security-Policy: default-src 'self'\n\n/console/*\n  Content-Security-Policy: default-src 'self'; require-trusted-types-for 'script'; trusted-types 'none'\n",
  'netlify.toml':
    '[[headers]]\n  for = "/sw.js"\n  [headers.values]\n    Cache-Control = "no-cache"\n\n' +
    '[[headers]]\n  for = "/offline/*"\n  [headers.values]\n    Cache-Control = "no-cache"\n\n' +
    '[[redirects]]\n  from = "/api/*"\n  to = "/.netlify/functions/:splat"\n',
};
for (const n of PAGE_ENTRIES) {
  BASE[`src/pages/${n}.ts`] = "import { t } from '../i18n/index';\nexport const page = t('page');\n";
}

function withFiles(overrides: Files): string {
  return makeTree({ ...BASE, ...overrides });
}

function problems(overrides: Files): string[] {
  return graph.checkBuild(withFiles(overrides)).errors as string[];
}

describe('stamp-sw', () => {
  it('writes the commit ref into the worker source', () => {
    const root = makeTree({ 'dist/sw.js': "const BUILD_ID = '__BUILD_ID__';\nconst C = `cc-${BUILD_ID}`;\n" });
    const id = stamp.stampServiceWorker({ dist: join(root, 'dist'), commit: 'a1b2c3d', now: 0 });
    expect(id).toBe('a1b2c3d');
    const text = readFileSync(join(root, 'dist/sw.js'), 'utf8');
    expect(text).toContain("const BUILD_ID = 'a1b2c3d';");
    expect(text).toContain('cc-${BUILD_ID}');
    expect(text).not.toContain('__BUILD_ID__');
  });

  it('falls back to a timestamp id when there is no commit ref', () => {
    const root = makeTree({ 'dist/sw.js': "const BUILD_ID = '__BUILD_ID__';\n" });
    const id = stamp.stampServiceWorker({ dist: join(root, 'dist'), commit: '', now: 1700000000000 });
    expect(id).toBe(`t${(1700000000000).toString(36)}`);
    expect(readFileSync(join(root, 'dist/sw.js'), 'utf8')).toContain(`'${id}'`);
  });

  it('refuses a commit ref with characters that do not belong in JavaScript source', () => {
    expect(() => stamp.buildIdFrom({ commit: "x';alert(1)//", now: 0 })).toThrow(/not allowed/);
  });

  it('fails when dist/sw.js is missing or has no token', () => {
    const empty = makeTree({ 'dist/index.html': '<!doctype html>' });
    expect(() => stamp.stampServiceWorker({ dist: join(empty, 'dist'), commit: 'abc', now: 0 })).toThrow(/missing/);
    const stamped = makeTree({ 'dist/sw.js': "const BUILD_ID = 'old';\n" });
    expect(() => stamp.stampServiceWorker({ dist: join(stamped, 'dist'), commit: 'abc', now: 0 })).toThrow(/no __BUILD_ID__/);
  });
});

describe('check-module-graph: a clean tree passes', () => {
  it('reports no problems for the base fixture', () => {
    const r = graph.checkBuild(withFiles({}));
    expect(r.errors).toEqual([]);
    expect(r.modules).toBeGreaterThan(9);
  });
});

describe('check-module-graph: sign-in and console import graph (PP4, PP5)', () => {
  it('fails when an auth page imports a module outside the denied set, and names the chain', () => {
    const errs = problems({
      'src/booking/price.ts': 'export const price = 1;\n',
      'src/pages/login.ts': "import { price } from '../booking/price';\nexport const x = price;\n",
    });
    expect(errs.some((e) => e.includes('src/pages/login.ts -> src/booking/price.ts') && e.includes('outside the console-denied set'))).toBe(true);
  });

  it('follows transitive imports through an allowed module', () => {
    const errs = problems({
      'src/booking/price.ts': 'export const price = 1;\n',
      'src/pages/_ui.ts': "import { price } from '../booking/price';\nexport const u = price;\n",
      'src/pages/signup.ts': "import { u } from './_ui';\nexport const s = u;\n",
    });
    expect(errs.some((e) => e.includes('src/pages/signup.ts -> src/pages/_ui.ts -> src/booking/price.ts'))).toBe(true);
  });

  it('fails when the console imports a module outside the denied set', () => {
    const errs = problems({
      'src/booking/price.ts': 'export const price = 1;\n',
      'src/console/index.ts': "import { price } from '../booking/price';\nexport const c = price;\n",
    });
    expect(errs.some((e) => e.includes('src/console/index.ts -> src/booking/price.ts'))).toBe(true);
  });

  it('allows i18n index, JSON catalogs, pwa CSS and npm packages', () => {
    const errs = problems({
      'src/console/index.ts':
        "import { t } from '../i18n/index';\nimport en from '../i18n/en.json';\nimport '../pwa/pwa.css';\nimport { createClient } from '@supabase/supabase-js';\nexport const c = [t, en, createClient];\n",
    });
    expect(errs).toEqual([]);
  });

  it('rejects other i18n files (only index.ts and JSON catalogs are denied)', () => {
    const errs = problems({
      'src/i18n/extra.ts': 'export const e = 1;\n',
      'src/console/index.ts': "import { e } from '../i18n/extra';\nexport const c = e;\n",
    });
    expect(errs.some((e) => e.includes('src/i18n/extra.ts'))).toBe(true);
  });

  it('ignores an import that is only in a comment', () => {
    const errs = problems({
      'src/booking/price.ts': 'export const price = 1;\n',
      'src/console/index.ts': "// import { price } from '../booking/price';\n/* import x from '../booking/price' */\nexport const c = 1;\n",
    });
    expect(errs).toEqual([]);
  });

  it('follows a literal dynamic import and refuses a non-literal one', () => {
    const literal = problems({
      'src/booking/price.ts': 'export const price = 1;\n',
      'src/console/index.ts': "export const load = () => import('../booking/price');\n",
    });
    expect(literal.some((e) => e.includes('src/booking/price.ts'))).toBe(true);
    const nonLiteral = problems({ 'src/console/index.ts': 'export const load = (p: string) => import(p);\n' });
    expect(nonLiteral.some((e) => e.includes('non-literal import()'))).toBe(true);
  });

  it('refuses import.meta.glob in the console graph', () => {
    const errs = problems({ 'src/console/index.ts': "export const all = import.meta.glob('../*.ts');\n" });
    expect(errs.some((e) => e.includes('import.meta.glob'))).toBe(true);
  });

  it('reports a relative import that does not resolve', () => {
    const errs = problems({ 'src/console/index.ts': "import { x } from './missing';\nexport const c = x;\n" });
    expect(errs.some((e) => e.includes("cannot resolve './missing'"))).toBe(true);
  });

  it('fails when an auth page entry is missing', () => {
    const errs = problems({ 'src/pages/mfa-enroll.ts': null });
    expect(errs.some((e) => e.includes('src/pages/mfa-enroll.ts is missing'))).toBe(true);
  });

  it('scanSpecifiers reads type-only and multi-line imports and export-from', () => {
    const s = graph.scanSpecifiers(
      "import type {\n  A,\n  B\n} from './a';\nexport * from './b';\nexport { c } from './c';\nimport './d.css';\n",
    );
    expect(s.specs).toEqual(['./a', './b', './c', './d.css']);
  });
});

describe('check-module-graph: service worker (PP3, W1)', () => {
  it('fails when a second service worker file is in dist/', () => {
    const errs = problems({ 'dist/assets/sw-old.js': "self.addEventListener('install', () => {});\n" });
    expect(errs.some((e) => e.includes('second service worker file'))).toBe(true);
  });

  it('fails when a page bundle carries a worker event listener', () => {
    const errs = problems({ 'dist/assets/app.js': "self.addEventListener('fetch', e => e);\n" });
    expect(errs.some((e) => e.includes('looks like a service worker'))).toBe(true);
  });

  it('fails when serviceWorker.register( appears in src/ outside src/pwa/register.ts', () => {
    const errs = problems({
      'src/booking/boot.ts': "export const boot = () => navigator.serviceWorker.register('/x.js');\n",
    });
    expect(errs.some((e) => e.includes('src/booking/boot.ts') && e.includes('serviceWorker.register('))).toBe(true);
  });

  it('fails when public/ carries a register call', () => {
    const errs = problems({ 'public/a.js': "navigator.serviceWorker.register('/a.js');\n" });
    expect(errs.some((e) => e.includes('public/a.js'))).toBe(true);
  });

  it('fails when dist/sw.js is missing', () => {
    const errs = problems({ 'dist/sw.js': null });
    expect(errs.some((e) => e.includes('dist/sw.js is missing'))).toBe(true);
  });

  it('fails when the build-id token was not stamped', () => {
    const errs = problems({ 'dist/sw.js': "const BUILD_ID = '__BUILD_ID__';\nself.addEventListener('fetch', () => {});\n" });
    expect(errs.some((e) => e.includes('__BUILD_ID__'))).toBe(true);
  });

  it('fails when two bundles register a worker', () => {
    const errs = problems({ 'dist/assets/other.js': "navigator.serviceWorker.register('/sw.js');\n" });
    expect(errs.some((e) => e.includes('appears in 2 files'))).toBe(true);
  });

  it('fails when any header sets Service-Worker-Allowed', () => {
    const fromTomlBlock = problems({
      'netlify.toml':
        '[[headers]]\n  for = "/*"\n  [headers.values]\n    Service-Worker-Allowed = "/"\n\n' +
        '[[headers]]\n  for = "/sw.js"\n  [headers.values]\n    Cache-Control = "no-cache"\n\n' +
        '[[headers]]\n  for = "/offline/*"\n  [headers.values]\n    Cache-Control = "no-cache"\n',
    });
    expect(fromTomlBlock.some((e) => e.includes('Service-Worker-Allowed'))).toBe(true);
    const inHeaders = problems({ 'dist/_headers': BASE['dist/_headers'] + '\n/sw.js\n  Service-Worker-Allowed: /\n' });
    expect(inHeaders.some((e) => e.includes('dist/_headers sets Service-Worker-Allowed'))).toBe(true);
  });

  it('fails when /sw.js or /offline/* lacks no-cache', () => {
    const errs = problems({
      'netlify.toml': '[[headers]]\n  for = "/sw.js"\n  [headers.values]\n    Cache-Control = "no-cache"\n',
    });
    expect(errs.some((e) => e.includes('/offline/*'))).toBe(true);
  });
});

describe('check-module-graph: console headers (X3) and agent bundle (A1)', () => {
  it('fails when the /console/* block lacks Trusted Types', () => {
    const errs = problems({ 'dist/_headers': "/*\n  Content-Security-Policy: default-src 'self'\n\n/console/*\n  Content-Security-Policy: default-src 'self'\n" });
    expect(errs.some((e) => e.includes('require-trusted-types-for'))).toBe(true);
  });

  it('fails when dist/_headers is missing', () => {
    const errs = problems({ 'dist/_headers': null });
    expect(errs.some((e) => e.includes('dist/_headers is missing'))).toBe(true);
  });

  it('fails when dist/ holds agents.json', () => {
    const errs = problems({ 'dist/agents.json': '{"agents":[]}' });
    expect(errs.some((e) => e.includes('dist/agents.json'))).toBe(true);
  });

  it('fails when dist/ holds a _generated folder', () => {
    const errs = problems({ 'dist/assets/_generated/prompts.js': 'export const p = 1;\n' });
    expect(errs.some((e) => e.includes('_generated'))).toBe(true);
  });
});

describe('build-headers.mjs', () => {
  function runHeaders(root: string, env: Record<string, string> = {}) {
    const clean = { ...process.env };
    delete clean.SUPABASE_URL;
    return spawnSync(process.execPath, [join(SCRIPTS, 'build-headers.mjs'), '--root', root], {
      env: { ...clean, ...env },
      encoding: 'utf8',
    });
  }

  it('writes a /console/* block with Trusted Types and frame-ancestors, after the site block', () => {
    const root = makeTree({ 'dist/index.html': '<!doctype html>' });
    const r = runHeaders(root);
    expect(r.status).toBe(0);
    const h = readFileSync(join(root, 'dist/_headers'), 'utf8');
    const siteAt = h.indexOf('/*\n');
    const consoleAt = h.indexOf('/console/*\n');
    expect(siteAt).toBe(0);
    expect(consoleAt).toBeGreaterThan(siteAt);
    const consoleBlock = h.slice(consoleAt);
    expect(consoleBlock).toContain("require-trusted-types-for 'script'");
    expect(consoleBlock).toContain("trusted-types 'none'");
    expect(consoleBlock).toContain("frame-ancestors 'none'");
    expect(consoleBlock.match(/frame-ancestors/g)).toHaveLength(1);
    expect(h).not.toMatch(/service-worker-allowed/i);
  });

  it('keeps the connect-src to one Supabase origin when SUPABASE_URL is set', () => {
    const root = makeTree({ 'dist/index.html': '<!doctype html>' });
    const r = runHeaders(root, { SUPABASE_URL: 'https://abcd1234.supabase.co' });
    expect(r.status).toBe(0);
    const h = readFileSync(join(root, 'dist/_headers'), 'utf8');
    expect(h.match(/connect-src 'self' https:\/\/abcd1234\.supabase\.co wss:\/\/abcd1234\.supabase\.co/g)).toHaveLength(2);
  });

  it('refuses a SUPABASE_URL with a path or a wildcard host', () => {
    const root = makeTree({ 'dist/index.html': '<!doctype html>' });
    expect(runHeaders(root, { SUPABASE_URL: 'https://abcd.supabase.co/rest' }).status).toBe(1);
    expect(runHeaders(root, { SUPABASE_URL: 'https://*.supabase.co' }).status).toBe(1);
    expect(existsSync(join(root, 'dist/_headers'))).toBe(false);
  });

  it('fails when dist/ is missing', () => {
    const root = makeTree({ 'netlify.toml': '' });
    expect(runHeaders(root).status).toBe(1);
  });
});
