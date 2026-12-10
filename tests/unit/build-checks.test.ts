// @vitest-environment node
// Unit tests for the build scripts owned by Nell: stamp-sw, build-headers and check-module-graph.
// Every case builds a fixture tree in a temp folder; no test reads or writes the real dist/ or src/.
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-ignore plain .mjs script, no declaration file
import * as stamp from '../../scripts/stamp-sw.mjs';
// @ts-ignore plain .mjs script, no declaration file
import * as graph from '../../scripts/check-module-graph.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = resolve(HERE, '../../scripts');
const REPO = resolve(HERE, '../..');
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

// The policies the build writes (scripts/build-headers.mjs, no SUPABASE_URL): the fixture is a valid build output.
const SITE_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'; frame-src 'none'";
const CONSOLE_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'";

// A clean fixture: every check passes. A test overrides or removes one file (null) to break exactly one rule.
const BASE: Files = {
  'src/main.ts': 'export const main = 1;\n',
  'src/i18n/index.ts': 'export const t = (k: string) => k;\n',
  'src/i18n/en.json': '{"a":"b"}\n',
  'src/pwa/register.ts': "export function reg() {\n  navigator.serviceWorker\n    .register('/sw.js');\n}\n",
  'src/pwa/pwa.css': 'body { color: black; }\n',
  'src/console/index.ts': "import { t } from '../i18n/index';\nexport const c = t('x');\n",
  'public/robots.txt': 'User-agent: *\n',
  'public/sw.js': "const BUILD_ID = 'abc123';\nself.addEventListener('fetch', () => {});\n",
  'dist/sw.js': "const BUILD_ID = 'abc123';\nself.addEventListener('fetch', () => {});\n",
  'dist/assets/index-x.js': "navigator.serviceWorker.register('/sw.js');\n",
  'dist/_headers': `/*\n  Content-Security-Policy: ${SITE_CSP}\n\n/console/*\n  Content-Security-Policy: ${CONSOLE_CSP}\n`,
  'netlify.toml':
    '[[headers]]\n  for = "/sw.js"\n  [headers.values]\n    Cache-Control = "no-cache"\n\n' +
    '[[headers]]\n  for = "/offline/*"\n  [headers.values]\n    Cache-Control = "no-cache"\n\n' +
    '[[headers]]\n  for = "/auth/*"\n  [headers.values]\n    Cross-Origin-Opener-Policy = "same-origin"\n\n' +
    '[[headers]]\n  for = "/console/*"\n  [headers.values]\n    Cross-Origin-Opener-Policy = "same-origin"\n\n' +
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
    expect(errs.some((e) => e.includes('src/pages/login.ts -> src/booking/price.ts') && e.includes('is outside the console write-deny list'))).toBe(true);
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

  it('allows denied modules (i18n index, src/auth) and npm packages in the console closure', () => {
    const errs = problems({
      'src/auth/session.ts': "export const s = 1;\n",
      'src/console/index.ts':
        "import { t } from '../i18n/index';\nimport { s } from '../auth/session';\nimport { createClient } from '@supabase/supabase-js';\nexport const c = [t, s, createClient];\n",
    });
    expect(errs).toEqual([]);
  });

  it('refuses the i18n JSON catalogs in the console closure, with no exceptions (CL-2)', () => {
    const errs = problems({
      'src/console/index.ts': "import en from '../i18n/en.json';\nexport const c = en;\n",
    });
    expect(errs.some((e) => e.includes('src/console/index.ts -> src/i18n/en.json') && e.includes('console write-deny list'))).toBe(true);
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
    // The site policy keeps the wss: origin for the worker and realtime; the console names the https origin only (W2-4).
    expect(h.match(/connect-src 'self' https:\/\/abcd1234\.supabase\.co wss:\/\/abcd1234\.supabase\.co;/g)).toHaveLength(1);
    expect(h.match(/connect-src 'self' https:\/\/abcd1234\.supabase\.co; manifest-src/g)).toHaveLength(1);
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

// ---- Argus T1 / Linus W2-3: the deny-list subset (sign-in) and the strict console set -----------------------------

const TOML = BASE['netlify.toml'] as string;
const CONSOLE_COOP = '[[headers]]\n  for = "/console/*"\n  [headers.values]\n    Cross-Origin-Opener-Policy = "same-origin"\n\n';

function headersWith(consoleCsp: string, siteCsp: string = SITE_CSP): string {
  return `/*\n  Content-Security-Policy: ${siteCsp}\n\n/console/*\n  Content-Security-Policy: ${consoleCsp}\n`;
}

describe('check-module-graph: sign-in closure is a subset of the console write-deny list (paths.ts)', () => {
  it('uses the paths.ts matcher: denied paths pass, writable pages and JSON do not', () => {
    expect(graph.isConsoleDenied('src/pages/shell.ts')).toBe(true);
    expect(graph.isConsoleDenied('src/pages/login.ts')).toBe(true);
    expect(graph.isConsoleDenied('src/pages/home.ts')).toBe(false);
    expect(graph.isConsoleDenied('src/i18n/en.json')).toBe(false);
  });

  it('fails when an auth entry imports a writable page (src/pages/home.ts), and names the chain', () => {
    const errs = problems({
      'src/pages/home.ts': "export const h = 1;\n",
      'src/pages/login.ts': "import { h } from './home';\nexport const x = h;\n",
    });
    expect(errs.some((e) => e.includes('src/pages/login.ts -> src/pages/home.ts') && e.includes('console write-deny list'))).toBe(true);
  });

  it('allows the i18n JSON catalog in the sign-in closure (text only, CL-2)', () => {
    const errs = problems({
      'src/pages/login.ts': "import en from '../i18n/en.json';\nexport const x = en;\n",
    });
    expect(errs).toEqual([]);
  });

  it('refuses a shared script under styles/ in the sign-in closure (only CSS is allowed there)', () => {
    const errs = problems({
      'styles/tool.js': 'export const t = 1;\n',
      'src/pages/login.ts': "import { t } from '../../styles/tool';\nexport const x = t;\n",
    });
    expect(errs.some((e) => e.includes('src/pages/login.ts -> styles/tool.js') && e.includes('console write-deny list'))).toBe(true);
  });

  it('follows a denied module through its own imports and still fails on a writable one', () => {
    const errs = problems({
      'src/pages/home.ts': "export const h = 1;\n",
      'src/pages/shell.ts': "import { h } from './home';\nexport const s = h;\n",
      'src/pages/login.ts': "import { s } from './shell';\nexport const x = s;\n",
    });
    expect(errs.some((e) => e.includes('src/pages/login.ts -> src/pages/shell.ts -> src/pages/home.ts'))).toBe(true);
  });

  it('passes when every sign-in module is denied and npm packages are allowed', () => {
    const errs = problems({
      'src/pages/login.ts': "import { t } from '../i18n/index';\nimport { createClient } from '@supabase/supabase-js';\nimport { s } from './shell';\nexport const x = [t, createClient, s];\n",
      'src/pages/shell.ts': "export const s = 1;\n",
    });
    expect(errs).toEqual([]);
  });
});

describe('check-module-graph: console closure is the strict set (W2-3)', () => {
  it('fails when the console imports a writable page (src/pages/book.ts)', () => {
    const errs = problems({
      'src/pages/book.ts': "export const b = 1;\n",
      'src/console/index.ts': "import { b } from '../pages/book';\nexport const c = b;\n",
    });
    expect(errs.some((e) => e.includes('src/console/index.ts -> src/pages/book.ts') && e.includes('console write-deny list'))).toBe(true);
  });

  it('allows any denied module in the console closure, including shell, main and pwa (they are on the list)', () => {
    const errs = problems({
      'src/pages/shell.ts': "export const s = 1;\n",
      'src/main.ts': "export const m = 1;\n",
      'src/pwa/pwa.ts': "export const p = 1;\n",
      'src/console/index.ts': "import { s } from '../pages/shell';\nimport { m } from '../main';\nimport { p } from '../pwa/pwa';\nexport const c = [s, m, p];\n",
    });
    expect(errs).toEqual([]);
  });

  it('refuses the shared styles CSS in the console closure, with no exceptions (CL-2)', () => {
    const errs = problems({
      'styles/main.css': 'body { color: black; }\n',
      'src/console/index.ts': "import '../../styles/main.css';\nexport const c = 1;\n",
    });
    expect(errs.some((e) => e.includes('src/console/index.ts -> styles/main.css') && e.includes('console write-deny list'))).toBe(true);
  });
});

describe('check-module-graph: COOP is on /console/* and /auth/* only (W2-2)', () => {
  it('fails when /console/* lacks Cross-Origin-Opener-Policy in netlify.toml', () => {
    const errs = problems({ 'netlify.toml': TOML.replace(CONSOLE_COOP, '') });
    expect(errs.some((e) => e.includes('/console/*') && e.includes('Cross-Origin-Opener-Policy'))).toBe(true);
  });

  it('fails when /auth/* lacks it', () => {
    const errs = problems({ 'netlify.toml': TOML.replace(CONSOLE_COOP.replace('/console/*', '/auth/*'), '') });
    expect(errs.some((e) => e.includes('/auth/*') && e.includes('Cross-Origin-Opener-Policy'))).toBe(true);
  });

  it('fails when COOP is set on /* in netlify.toml', () => {
    const errs = problems({
      'netlify.toml': TOML + '[[headers]]\n  for = "/*"\n  [headers.values]\n    Cross-Origin-Opener-Policy = "same-origin"\n',
    });
    expect(errs.some((e) => e.includes('/*') && e.includes('only /console/* and /auth/*'))).toBe(true);
  });

  it('fails when dist/_headers sets COOP anywhere', () => {
    const errs = problems({ 'dist/_headers': headersWith(CONSOLE_CSP) + '\n/sw.js\n  Cross-Origin-Opener-Policy: same-origin\n' });
    expect(errs.some((e) => e.includes('dist/_headers sets Cross-Origin-Opener-Policy'))).toBe(true);
  });
});

describe('check-module-graph: console CSP, every directive (W2-4) and site form-action (W2-7)', () => {
  it('passes the exact console policy', () => {
    expect(problems({ 'dist/_headers': headersWith(CONSOLE_CSP) })).toEqual([]);
  });

  it('fails when a directive is missing (frame-ancestors)', () => {
    const errs = problems({ 'dist/_headers': headersWith(CONSOLE_CSP.replace("frame-ancestors 'none'; ", '')) });
    expect(errs.some((e) => e.includes('console CSP lacks frame-ancestors'))).toBe(true);
  });

  it('fails when a directive has a weaker value (script-src unsafe-inline, worker-src self)', () => {
    const errs = problems({
      'dist/_headers': headersWith(CONSOLE_CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace("worker-src 'none'", "worker-src 'self'")),
    });
    expect(errs.some((e) => e.includes('console CSP script-src'))).toBe(true);
    expect(errs.some((e) => e.includes('console CSP worker-src'))).toBe(true);
  });

  it('fails on an unexpected directive and on a wildcard connect-src', () => {
    const extra = problems({ 'dist/_headers': headersWith(CONSOLE_CSP + "; media-src 'self'") });
    expect(extra.some((e) => e.includes('unexpected directive media-src'))).toBe(true);
    const wild = problems({ 'dist/_headers': headersWith(CONSOLE_CSP.replace("connect-src 'self'", 'connect-src https://*.supabase.co')) });
    expect(wild.some((e) => e.includes('connect-src'))).toBe(true);
  });

  it('accepts one https Supabase origin in connect-src and refuses two', () => {
    const one = problems({ 'dist/_headers': headersWith(CONSOLE_CSP.replace("connect-src 'self'", 'connect-src \'self\' https://abcd1234.supabase.co')) });
    expect(one).toEqual([]);
    const two = problems({
      'dist/_headers': headersWith(CONSOLE_CSP.replace("connect-src 'self'", "connect-src 'self' https://abcd1234.supabase.co https://efgh5678.supabase.co")),
    });
    expect(two.some((e) => e.includes('connect-src'))).toBe(true);
  });

  it("fails when the site policy drops form-action 'none' (W2-7)", () => {
    const errs = problems({ 'dist/_headers': headersWith(CONSOLE_CSP, SITE_CSP.replace("form-action 'none'", "form-action 'self'")) });
    expect(errs.some((e) => e.includes("site CSP lacks form-action 'none'"))).toBe(true);
  });
});

describe('check-module-graph: dist layout outside assets/ (W2-5)', () => {
  it('fails on HTML under dist/assets/', () => {
    const errs = problems({ 'dist/assets/page.html': '<!doctype html>' });
    expect(errs.some((e) => e.includes('HTML under dist/assets/'))).toBe(true);
  });

  it('fails on a script outside dist/assets/ other than sw.js', () => {
    const errs = problems({ 'dist/js/app.js': 'export const a = 1;\n' });
    expect(errs.some((e) => e.includes('dist/js/app.js') && e.includes('W2-5'))).toBe(true);
  });

  it('fails on a source map outside assets/, and allows the static types and sw.js', () => {
    expect(problems({ 'dist/sw.map': '{}' }).some((e) => e.includes('dist/sw.map'))).toBe(true);
    expect(problems({ 'dist/icons/icon-192.png': 'x', 'dist/guide/index.html': '<!doctype html>', 'dist/robots.txt': 'x' })).toEqual([]);
  });
});

describe('build-headers output passes the gate (end to end)', () => {
  it('writes a dist/_headers that check-module-graph accepts for the console and the site', () => {
    const root = makeTree({ ...BASE, 'dist/_headers': null, 'dist/index.html': '<!doctype html>' });
    const r = spawnSync(process.execPath, [join(SCRIPTS, 'build-headers.mjs'), '--root', root], {
      env: { ...process.env, SUPABASE_URL: 'https://abcd1234.supabase.co' },
      encoding: 'utf8',
    });
    expect(r.status).toBe(0);
    const headers = readFileSync(join(root, 'dist/_headers'), 'utf8');
    expect(graph.consoleCspProblems(graph.parseHeadersFile(headers).get('/console/*').get('content-security-policy'))).toEqual([]);
    expect(graph.sitePolicyProblems(graph.parseHeadersFile(headers))).toEqual([]);
    expect(graph.checkBuild(root).errors).toEqual([]);
  });
});

describe('check-module-graph: shared kinds and the console closure (CL-2)', () => {
  it('the sign-in closure takes i18n JSON and styles CSS only; the console takes no exceptions', () => {
    expect(graph.isSignInShared('src/i18n/es.json')).toBe(true);
    expect(graph.isSignInShared('styles/main.css')).toBe(true);
    expect(graph.isSignInShared('styles/tool.js')).toBe(false);
    expect(graph.isSignInShared('src/i18n/index.ts')).toBe(false);
    expect(graph.isConsoleAllowed('src/i18n/es.json')).toBe(false);
    expect(graph.isConsoleAllowed('styles/main.css')).toBe(false);
    expect(graph.isConsoleAllowed('src/console/main.ts')).toBe(true);
  });
});

describe('check-module-graph: HTML entries and CSS references (CL-2)', () => {
  const LOGIN_HTML =
    '<!doctype html>\n<link rel="manifest" href="/manifest.webmanifest">\n' +
    '<link rel="stylesheet" href="/styles/main.css">\n<script type="module" src="/src/pages/login.ts"></script>\n';

  it('follows a sign-in page to its script and its shared stylesheet, and passes', () => {
    const errs = problems({ 'auth/login/index.html': LOGIN_HTML, 'styles/main.css': 'body { color: black; }\n' });
    expect(errs).toEqual([]);
  });

  it('fails when a sign-in page loads a writable script, and names the chain from the page', () => {
    const errs = problems({
      'auth/login/index.html': '<script type="module" src="/src/pages/home.ts"></script>\n',
      'src/pages/home.ts': 'export const h = 1;\n',
    });
    expect(errs.some((e) => e.includes('auth/login/index.html -> src/pages/home.ts') && e.includes('console write-deny list'))).toBe(true);
  });

  it('fails when a console page links the shared stylesheet (no exceptions)', () => {
    const errs = problems({
      'console/index.html': '<link rel="stylesheet" href="/styles/main.css">\n<script type="module" src="/src/console/main.ts"></script>\n',
      'styles/main.css': 'body { color: black; }\n',
      'src/console/main.ts': 'export const m = 1;\n',
    });
    expect(errs.some((e) => e.includes('console/index.html -> styles/main.css') && e.includes('is outside'))).toBe(true);
  });

  it('refuses an external resource in a page', () => {
    const errs = problems({ 'auth/login/index.html': '<script src="https://cdn.example.com/x.js"></script>\n' });
    expect(errs.some((e) => e.includes('external resource'))).toBe(true);
  });

  it('refuses @import in console CSS', () => {
    const errs = problems({
      'src/console/index.ts': "import './app.css';\nexport const c = 1;\n",
      'src/console/app.css': '@import "./base.css";\n',
      'src/console/base.css': 'a { color: red; }\n',
    });
    expect(errs.some((e) => e.includes('uses @import') && e.includes('console CSS'))).toBe(true);
  });

  it('allows @import in the shared sign-in stylesheets', () => {
    const errs = problems({
      'auth/login/index.html': LOGIN_HTML,
      'styles/main.css': '@import "./base.css";\n',
      'styles/base.css': 'a { color: red; }\n',
    });
    expect(errs).toEqual([]);
  });

  it('refuses a CSS url() to a missing stylesheet', () => {
    const errs = problems({
      'src/console/index.ts': "import './app.css';\nexport const c = 1;\n",
      'src/console/app.css': 'div { background: url("./missing.css"); }\n',
    });
    expect(errs.some((e) => e.includes("cannot resolve './missing.css'"))).toBe(true);
  });
});

describe('check-module-graph: Vite page entries and the dist pages under /auth/, /console/, /offline/, /account/, /pro/ (CL-3)', () => {
  it('fails when a dist page under /pro/ is not the output of a Vite entry', () => {
    const errs = problems({ 'dist/pro/extra.html': '<!doctype html>' });
    expect(errs.some((e) => e.includes('dist/pro/extra.html') && e.includes('CL-3'))).toBe(true);
  });

  it('passes a dist page that comes from a Vite entry', () => {
    const errs = problems({ 'pro/index.html': '<!doctype html>', 'dist/pro/index.html': '<!doctype html>' });
    expect(errs).toEqual([]);
  });

  it('flags a non-entry file under /offline/ and /account/', () => {
    const errs = problems({ 'dist/offline/x.txt': 'x', 'dist/account/notes.txt': 'x' });
    expect(errs.some((e) => e.includes('dist/offline/x.txt') && e.includes('CL-3'))).toBe(true);
    expect(errs.some((e) => e.includes('dist/account/notes.txt') && e.includes('CL-3'))).toBe(true);
  });

  it('does not flag /pros/ (a different folder from /pro/)', () => {
    const errs = problems({ 'dist/pros/x.html': '<!doctype html>' });
    expect(errs.some((e) => e.includes('CL-3'))).toBe(false);
  });

  it('pins the entry mirror to the real vite.config.ts input list', async () => {
    const cfg = (await import('../../vite.config')).default as unknown as {
      build: { rollupOptions: { input: Record<string, string> } };
    };
    const fromConfig = Object.values(cfg.build.rollupOptions.input)
      .map((p) => relative(REPO, p).split(sep).join('/'))
      .sort();
    expect(fromConfig).toEqual([...graph.pageEntryPaths(REPO)].sort());
  });
});

describe('build chain and function bundle (CL-6)', () => {
  it('runs the module-graph gate before the dist scan, and the generated-bundle scan after it', () => {
    const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { scripts: { build: string } };
    const cmds = pkg.scripts.build.split('&&').map((s) => s.trim());
    const at = (needle: string) => cmds.findIndex((c) => c.includes(needle));
    const gate = at('check-module-graph.mjs');
    const scanDist = at('secret-scan.mjs dist');
    const scanGenerated = at('secret-scan.mjs netlify/functions/_generated');
    expect(gate).toBeGreaterThan(-1);
    expect(scanDist).toBeGreaterThan(gate);
    expect(scanGenerated).toBeGreaterThan(scanDist);
  });

  it('ships only the generated bundle to the functions (no raw knowledge or agent files)', () => {
    const toml = readFileSync(join(REPO, 'netlify.toml'), 'utf8');
    expect(toml).toMatch(/included_files = \["netlify\/functions\/_generated\/\*\*"\]/);
    expect(toml).not.toMatch(/included_files[^\n]*knowledge/);
    expect(toml).not.toMatch(/included_files[^\n]*\.claude/);
  });

  it('no function reads the file system at run time (so the raw knowledge is not needed)', () => {
    const files: string[] = [];
    const visit = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name !== '_generated') visit(full);
        } else if (/\.m?ts$/.test(name)) files.push(full);
      }
    };
    visit(join(REPO, 'netlify/functions'));
    const offenders = files.filter((f) => /from ['"](?:node:)?fs(?:\/promises)?['"]|\breadFileSync\b|\breadFile\(/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
