#!/usr/bin/env node
// Build checks for the console, the sign-in pages, the headers and the service worker (owner: Nell).
// Runs after `vite build`, stamp-sw and build-headers (see package.json "build"). It reads no secret.
//
// (a) Service worker (PP3, W1): exactly one worker, dist/sw.js; `serviceWorker.register(` only in src/pwa/register.ts;
//     no Service-Worker-Allowed header anywhere; netlify.toml sets no-cache for /sw.js and /offline/*.
// (b) Module graph (PP4, PP5, Argus T1, Linus W2-3, Argus CL-2), two closures:
//     - sign-in: the closure of the sign-in HTML pages (auth/**/*.html) and their src/pages entries must be inside the
//       console write-deny list (paths.ts checkPath() itself, so the list is never copied here). Two shared kinds are
//       also allowed, text only: the i18n JSON catalogs (src/i18n/*.json) and the shared stylesheets (styles/**/*.css).
//     - console: the closure of console/**/*.html and src/console/** must be inside the write-deny list with NO
//       exceptions: CSS and JSON included, so console strings and styles live under src/console/. @import is refused
//       in console CSS.
//     Followed edges: ES imports, literal dynamic import(), HTML <script src> and <link href>, CSS @import and url().
//     Refused: a non-literal import(), import.meta.glob, and any external (http, https, protocol-relative) reference.
//     A failure prints the chain from the entry to the offending module.
// (c) A1: dist/ holds no agents.json and no _generated/ folder. CL-3: every dist/ file under /auth/, /console/,
//     /offline/, /account/ or /pro/ is the output of a Vite page entry (the same discovery as vite.config.ts).
// (d) X3, W2-4: dist/_headers has the /console/* block with the full console CSP (every directive checked); the site
//     block has form-action 'none'.
// (e) W2-2: Cross-Origin-Opener-Policy same-origin on /console/* and /auth/* in netlify.toml, and on no other path.
// (f) W2-5: outside dist/assets/ only static file types plus sw.js and _headers; no HTML under dist/assets/.
//
// Usage: node scripts/check-module-graph.mjs [--root <repo>]
// This is a line-based scanner, not a full parser. It is a build gate for this repository's own code, not a sandbox.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The one matcher for the console write-deny list: paths.ts. Loaded from this repository, never from --root (a fixture
// tree has no paths.ts). Node 22.13+ strips the types; paths.ts has no imports, so a data: URL import is enough.
const HERE = dirname(fileURLToPath(import.meta.url));
const POLICY_TS = resolve(HERE, '../netlify/functions/_lib/console/paths.ts');
if (typeof stripTypeScriptTypes !== 'function') {
  throw new Error('check-module-graph: needs Node 22.13 or later (module.stripTypeScriptTypes) to read paths.ts');
}
const policy = await import(
  `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(readFileSync(POLICY_TS, 'utf8'))).toString('base64')}`
);
const PROTECTED = 'path is protected';

export const AUTH_ENTRY_NAMES = [
  'login', 'signup', 'forgot', 'reset', 'callback', 'check-email', 'mfa', 'mfa-enroll', 'account',
];
export const AUTH_ENTRIES = AUTH_ENTRY_NAMES.map((n) => `src/pages/${n}.ts`);

const ENTRY_EXT = /\.(?:m?ts|tsx|m?js|jsx)$/;
const TEXT_EXT = /\.(?:m?ts|tsx|m?js|jsx|cjs|html|json|css)$/;
const REGISTER_RE = /serviceWorker\s*(?:\?\.|\.)\s*register\s*\(/;
const SW_LISTENER_RE = /addEventListener\(\s*['"](?:install|activate|fetch)['"]/;
const SW_NAME_RE = /^(?:sw|service-?worker|workbox)[^/]*\.m?js$/i;
const REGISTER_ALLOWED = 'src/pwa/register.ts';

// CL-2 (Argus): the sign-in closure may also hold the i18n JSON catalogs and the shared CSS under styles/ (text only).
// Stylesheets only: a shared .js under styles/ would not be denied and would open a hole.
export function isSignInShared(rel) {
  return /^src\/i18n\/[^/]+\.json$/.test(rel) || /^styles\/(?:[^/]+\/)*[^/]+\.css$/.test(rel);
}

// CL-2: the console closure has no exceptions. Every module in it must be denied by paths.ts.
export function isConsoleAllowed(rel) {
  return isConsoleDenied(rel);
}

// The sign-in rule: a module is acceptable when the console write-deny list protects it (paths.ts, same matcher).
export function isConsoleDenied(rel) {
  return policy.checkPath(rel) === PROTECTED;
}

export function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

// Static `import ... from 'x'`, `import 'x'`, `export ... from 'x'` and literal `import('x')`.
const STATIC_RE = /(?:^|[^\w$.])(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\bfrom\s*)?['"]([^'"\n]+)['"]/gm;
const DYNAMIC_LITERAL_RE = /(?<![\w$.])import\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g;
const DYNAMIC_NONLITERAL_RE = /(?<![\w$.])import\s*\(\s*(?![\s'"])/;
const IMPORT_GLOB_RE = /import\.meta\.glob/;

export function scanSpecifiers(text) {
  const specs = [];
  for (const m of text.matchAll(STATIC_RE)) specs.push(m[1]);
  for (const m of text.matchAll(DYNAMIC_LITERAL_RE)) specs.push(m[2]);
  return {
    specs,
    nonLiteralDynamic: DYNAMIC_NONLITERAL_RE.test(text),
    importGlob: IMPORT_GLOB_RE.test(text),
  };
}

function isFile(p) {
  return existsSync(p) && statSync(p).isFile();
}

function isDir(p) {
  return existsSync(p) && statSync(p).isDirectory();
}

function relPosix(root, full) {
  return relative(root, full).split(sep).join('/');
}

// Lists files under dir as posix paths relative to base (default: dir). Symbolic links are not followed.
export function walk(dir, base = dir, out = []) {
  if (!isDir(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else if (e.isFile()) out.push(relPosix(base, full));
  }
  return out;
}

// Resolves a relative or root-absolute specifier to a repo-relative path. null = a bare npm package (not checked),
// undefined = a relative path that does not resolve to a file.
export function resolveSpec(root, fromRel, spec) {
  if (!(spec.startsWith('.') || spec.startsWith('/'))) return null;
  const clean = spec.split(/[?#]/)[0];
  const base = spec.startsWith('/') ? join(root, clean) : join(root, dirname(fromRel), clean);
  const cands = [base];
  for (const ext of ['.ts', '.tsx', '.mts', '.js', '.mjs', '.json', '.css']) cands.push(base + ext);
  if (/\.(?:m?js|jsx)$/.test(clean)) {
    const stem = base.replace(/\.(?:m?js|jsx)$/, '');
    cands.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`);
  }
  for (const ext of ['.ts', '.tsx', '.mts', '.js', '.mjs']) cands.push(join(base, `index${ext}`));
  for (const c of cands) if (isFile(c)) return relPosix(root, resolve(c));
  return undefined;
}

// Walks the static import closure of entries. Every module must pass `allowed`; a module that fails is reported with
// the chain from the entry that reached it, and its imports are not followed.
// CL-2: HTML entry references (<script src>, <link href>), CSS references (@import, url()) and their classification.
const MODULE_EXT_RE = /\.(?:m?ts|tsx|m?js|jsx|css|json)$/;
const HTML_EXT_RE = /\.html$/;
const CSS_IMPORT_RE = /@import\s+(?:url\(\s*(['"]?)([^'")\s]+)\1\s*\)|(['"])([^'"\n]+)\3)/g;
const CSS_URL_RE = /url\(\s*(['"]?)([^'")\s]+)\1\s*\)/g;
const HTML_TAG_RE = /<(script|link)\b([^>]*)>/gi;

export function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, '');
}

// <script src="..."> and <link href="..."> of an HTML page. Inline scripts carry no reference (the CSP refuses them).
export function htmlRefs(text) {
  const refs = [];
  for (const m of stripHtmlComments(text).matchAll(HTML_TAG_RE)) {
    const want = m[1].toLowerCase() === 'script' ? 'src' : 'href';
    const attr = new RegExp(`(?:^|\\s)${want}\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(m[2]);
    if (attr) refs.push(attr[2]);
  }
  return refs;
}

// @import targets and url() targets of a stylesheet.
export function cssRefs(text) {
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const imports = [...stripped.matchAll(CSS_IMPORT_RE)].map((m) => m[2] ?? m[4]);
  const urls = [...stripped.matchAll(CSS_URL_RE)].map((m) => m[2]);
  return { imports, urls };
}

// Classifies one reference. `strictMissing`: an unresolved reference is an error (always for ES imports; for HTML and
// CSS only when it names a module). Static files (images, fonts, the manifest) are not code and are not walked; a
// root-absolute static reference may point at public/, which is served from the root.
function refTarget(root, fromRel, spec, relative, strictMissing) {
  if (spec.startsWith('data:')) return { skip: true };
  if (/^(?:https?:)?\/\//i.test(spec)) return { external: true };
  const s = relative && !(spec.startsWith('/') || spec.startsWith('.')) ? `./${spec}` : spec;
  const clean = s.split(/[?#]/)[0];
  let t = resolveSpec(root, fromRel, s);
  if (t === null) return { skip: true }; // npm package (ES imports only)
  if (t === undefined && s.startsWith('/')) {
    const p = join(root, 'public', clean);
    if (isFile(p)) t = relPosix(root, p);
  }
  if (t === undefined) {
    return strictMissing || MODULE_EXT_RE.test(clean) ? { missing: true } : { static: true };
  }
  return MODULE_EXT_RE.test(t) ? { module: t } : { static: true };
}

// Walks the closure of entries. Every module must pass `allowed`; a module that fails is reported with the chain from
// the entry that reached it, and its references are not followed. opts.forbidCssImport refuses @import in CSS.
function walkClosure(root, entries, allowed, label, name, opts = {}) {
  const errors = [];
  const chains = new Map(); // rel -> chain from an entry
  const queue = [];
  for (const e of entries) {
    if (!chains.has(e)) {
      chains.set(e, [e]);
      queue.push(e);
    }
  }
  while (queue.length > 0) {
    const rel = queue.shift();
    const chain = chains.get(rel);
    if (!allowed(rel)) {
      errors.push(`${chain.join(' -> ')}: ${rel} is outside ${label}`);
      continue;
    }
    const raw = readFileSync(join(root, rel), 'utf8');
    const follow = (spec, relative, strictMissing) => {
      const r = refTarget(root, rel, spec, relative, strictMissing);
      if (r.skip || r.static) return;
      if (r.external) {
        errors.push(`${chain.join(' -> ')}: ${rel} loads an external resource '${spec}' (the ${name} closure is self-contained)`);
        return;
      }
      if (r.missing) {
        errors.push(`${rel}: cannot resolve '${spec}'`);
        return;
      }
      if (!chains.has(r.module)) {
        chains.set(r.module, [...chain, r.module]);
        queue.push(r.module);
      }
    };
    if (HTML_EXT_RE.test(rel)) {
      for (const spec of htmlRefs(raw)) follow(spec, true, false);
    } else if (/\.css$/.test(rel)) {
      const { imports, urls } = cssRefs(raw);
      if (opts.forbidCssImport && imports.length > 0) {
        errors.push(`${chain.join(' -> ')}: ${rel} uses @import, which the ${name} CSS forbids (CL-2)`);
      }
      for (const spec of [...imports, ...urls]) follow(spec, true, false);
    } else if (/\.json$/.test(rel)) {
      // A JSON catalog is data: no references.
    } else {
      const text = stripComments(raw);
      const scan = scanSpecifiers(text);
      if (scan.importGlob) errors.push(`${rel}: import.meta.glob cannot be checked in the ${name} graph`);
      if (scan.nonLiteralDynamic) errors.push(`${rel}: a non-literal import() cannot be checked in the ${name} graph`);
      for (const spec of scan.specs) follow(spec, false, true);
    }
  }
  return { errors, modules: chains.size };
}

export function checkModuleGraph(root) {
  const errors = [];
  const signInEntries = [];
  for (const e of AUTH_ENTRIES) {
    if (isFile(join(root, e))) signInEntries.push(e);
    else errors.push(`auth page entry ${e} is missing (update AUTH_ENTRIES if the page moved)`);
  }
  const consoleEntries = walk(join(root, 'src/console'), root).filter((rel) => ENTRY_EXT.test(rel));
  // CL-2: the HTML pages are entries too, so their <script> and <link> references are followed.
  const authPages = walk(join(root, 'auth'), root).filter((rel) => HTML_EXT_RE.test(rel));
  const consolePages = walk(join(root, 'console'), root).filter((rel) => HTML_EXT_RE.test(rel));

  const signIn = walkClosure(
    root,
    [...signInEntries, ...authPages],
    (rel) => isConsoleDenied(rel) || isSignInShared(rel),
    'the console write-deny list (paths.ts), or the shared i18n JSON and styles/*.css',
    'sign-in',
  );
  const consoleGraph = walkClosure(
    root,
    [...consoleEntries, ...consolePages],
    isConsoleAllowed,
    'the console write-deny list (paths.ts), with no exceptions',
    'console',
    { forbidCssImport: true },
  );
  return {
    errors: [...errors, ...signIn.errors, ...consoleGraph.errors],
    modules: signIn.modules + consoleGraph.modules,
  };
}

export function checkServiceWorkers(root) {
  const errors = [];
  // (a1) register( only in src/pwa/register.ts. Scanned: every source folder that can hold script or HTML.
  for (const dir of ['src', 'public', 'offline']) {
    for (const rel of walk(join(root, dir), root)) {
      if (!TEXT_EXT.test(rel) || rel === REGISTER_ALLOWED) continue;
      if (REGISTER_RE.test(readFileSync(join(root, rel), 'utf8'))) {
        errors.push(`${rel}: calls serviceWorker.register( outside ${REGISTER_ALLOWED}`);
      }
    }
  }

  const dist = join(root, 'dist');
  if (!isDir(dist)) {
    errors.push('dist/ is missing; run the build first');
    return errors;
  }
  const swFile = join(dist, 'sw.js');
  if (!isFile(swFile)) {
    errors.push('dist/sw.js is missing (the one service worker)');
  } else {
    const sw = readFileSync(swFile, 'utf8');
    if (sw.includes('__BUILD_ID__')) errors.push('dist/sw.js still holds the __BUILD_ID__ token (stamp-sw did not run)');
    if (REGISTER_RE.test(sw)) errors.push('dist/sw.js calls serviceWorker.register(; a worker must not register itself');
  }

  // (a2) exactly one worker in dist/, and only the bundle that holds src/pwa/register.ts may register.
  const files = walk(dist);
  for (const rel of files) {
    if (rel !== 'sw.js' && SW_NAME_RE.test(basename(rel))) {
      errors.push(`dist/${rel}: a second service worker file (only dist/sw.js is allowed)`);
    }
  }
  let registerFiles = 0;
  for (const rel of files) {
    if (!/\.(?:m?js|html)$/.test(rel)) continue;
    const text = readFileSync(join(dist, rel), 'utf8');
    if (rel !== 'sw.js' && SW_LISTENER_RE.test(text)) {
      errors.push(`dist/${rel}: looks like a service worker (install, activate or fetch listener) and is not dist/sw.js`);
    }
    if (REGISTER_RE.test(text)) registerFiles += 1;
  }
  if (registerFiles > 1) errors.push(`serviceWorker.register( appears in ${registerFiles} files in dist/ (expected at most 1)`);
  return errors;
}

// Parses netlify.toml [[headers]] blocks: each block starts at a line beginning with [[ and holds `for` and values.
function headerBlocks(toml) {
  const out = new Map();
  for (const chunk of toml.split(/^(?=\[\[)/m)) {
    if (!chunk.startsWith('[[headers]]')) continue;
    const m = chunk.match(/^\s*for\s*=\s*"([^"]+)"/m);
    if (m) out.set(m[1], chunk);
  }
  return out;
}

// Parses a Netlify _headers file: a path line starts at column 0, header lines are indented. Names are lower-cased.
export function parseHeadersFile(text) {
  const out = new Map();
  let cur = null;
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue;
    if (!/^\s/.test(raw)) {
      cur = raw.trim();
      out.set(cur, new Map());
      continue;
    }
    const m = raw.trim().match(/^([A-Za-z-]+):\s*(.*)$/);
    if (m && cur) out.get(cur).set(m[1].toLowerCase(), m[2]);
  }
  return out;
}

// Splits a CSP into directive -> tokens. A repeated directive is reported as a duplicate.
export function parseCsp(value) {
  const map = new Map();
  const dups = [];
  for (const part of value.split(';')) {
    const t = part.trim().split(/\s+/).filter(Boolean);
    if (t.length === 0) continue;
    const name = t[0].toLowerCase();
    if (map.has(name)) dups.push(name);
    map.set(name, t.slice(1));
  }
  return { map, dups };
}

// W2-4: the console CSP, every directive exact. connect-src is 'self' plus at most one https Supabase project origin.
const CONSOLE_CSP_EXACT = {
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'manifest-src': ["'self'"],
  'worker-src': ["'none'"],
  'frame-src': ["'none'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
  'frame-ancestors': ["'none'"],
  'require-trusted-types-for': ["'script'"],
  'trusted-types': ["'none'"],
};
const SUPABASE_ORIGIN_RE = /^https:\/\/[a-z0-9-]+\.supabase\.co$/;

export function consoleCspProblems(value) {
  const errors = [];
  const { map, dups } = parseCsp(value);
  for (const d of dups) errors.push(`console CSP repeats ${d} (W2-4)`);
  for (const name of map.keys()) {
    if (name !== 'connect-src' && !(name in CONSOLE_CSP_EXACT)) errors.push(`console CSP has an unexpected directive ${name} (W2-4)`);
  }
  for (const [name, want] of Object.entries(CONSOLE_CSP_EXACT)) {
    const got = map.get(name);
    if (!got) errors.push(`console CSP lacks ${name} (W2-4)`);
    else if (got.join(' ') !== want.join(' ')) errors.push(`console CSP ${name} is "${got.join(' ')}", expected "${want.join(' ')}" (W2-4)`);
  }
  const connect = map.get('connect-src');
  if (!connect) {
    errors.push('console CSP lacks connect-src (W2-4)');
  } else {
    const [first, ...rest] = connect;
    if (first !== "'self'" || rest.length > 1 || (rest.length === 1 && !SUPABASE_ORIGIN_RE.test(rest[0]))) {
      errors.push(`console CSP connect-src must be 'self' plus at most one https://<ref>.supabase.co origin (W2-4)`);
    }
  }
  return errors;
}

// The site policy keeps form-action 'none' (W2-7) and never sets COOP (W2-2).
export function sitePolicyProblems(headers) {
  const errors = [];
  const site = headers.get('/*');
  if (!site) return ['dist/_headers has no /* block'];
  const csp = site.get('content-security-policy');
  if (!csp) errors.push('dist/_headers /* block has no Content-Security-Policy');
  else if (parseCsp(csp).map.get('form-action')?.join(' ') !== "'none'") errors.push("site CSP lacks form-action 'none' (W2-7)");
  if (site.has('cross-origin-opener-policy')) errors.push('dist/_headers sets Cross-Origin-Opener-Policy on /* (W2-2: only /console/* and /auth/*)');
  return errors;
}

export function checkConfig(root) {
  const errors = [];
  const toml = join(root, 'netlify.toml');
  if (!isFile(toml)) {
    errors.push('netlify.toml is missing');
  } else {
    const text = readFileSync(toml, 'utf8');
    const blocks = headerBlocks(text);
    for (const path of ['/sw.js', '/offline/*']) {
      const block = blocks.get(path);
      if (!block || !/Cache-Control\s*=\s*"no-cache"/.test(block)) {
        errors.push(`netlify.toml: ${path} needs Cache-Control = "no-cache" (W1, docs/02)`);
      }
    }
    if (/service-worker-allowed/i.test(text)) errors.push('netlify.toml sets Service-Worker-Allowed (W1 forbids it)');
    // W2-2: COOP same-origin on /console/* and /auth/* only.
    const coopPaths = ['/console/*', '/auth/*'];
    for (const path of coopPaths) {
      const block = blocks.get(path);
      if (!block || !/Cross-Origin-Opener-Policy\s*=\s*"same-origin"/.test(block)) {
        errors.push(`netlify.toml: ${path} needs Cross-Origin-Opener-Policy = "same-origin" (W2-2)`);
      }
    }
    for (const [path, block] of blocks) {
      if (!coopPaths.includes(path) && /Cross-Origin-Opener-Policy/i.test(block)) {
        errors.push(`netlify.toml: ${path} sets Cross-Origin-Opener-Policy (W2-2: only /console/* and /auth/*)`);
      }
    }
  }

  const headers = join(root, 'dist', '_headers');
  if (!isFile(headers)) {
    errors.push('dist/_headers is missing (build-headers did not run)');
  } else {
    const h = readFileSync(headers, 'utf8');
    if (/service-worker-allowed/i.test(h)) errors.push('dist/_headers sets Service-Worker-Allowed (W1 forbids it)');
    if (/cross-origin-opener-policy/i.test(h)) errors.push('dist/_headers sets Cross-Origin-Opener-Policy (W2-2: set it in netlify.toml)');
    const parsed = parseHeadersFile(h);
    errors.push(...sitePolicyProblems(parsed));
    const consoleBlock = parsed.get('/console/*');
    if (!consoleBlock) {
      errors.push('dist/_headers has no /console/* block (X3)');
    } else {
      const csp = consoleBlock.get('content-security-policy');
      if (!csp) errors.push('dist/_headers /console/* block has no Content-Security-Policy (X3)');
      else errors.push(...consoleCspProblems(csp));
    }
  }
  return errors;
}

// A1: nothing generated for the agent console may reach the public output.
export function checkNoAgentBundle(root) {
  const errors = [];
  const dist = join(root, 'dist');
  for (const rel of walk(dist)) {
    if (basename(rel) === 'agents.json' || rel.split('/').includes('_generated')) {
      errors.push(`dist/${rel}: the agent bundle must never ship in dist/ (A1, A2)`);
    }
  }
  return errors;
}

// W2-5: outside dist/assets/, only static file types plus sw.js and _headers. No HTML under dist/assets/.
const STATIC_EXT = new Set(['.html', '.css', '.json', '.webmanifest', '.txt', '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.avif', '.svg', '.ico', '.woff', '.woff2']);
export function checkDistLayout(root) {
  const errors = [];
  const dist = join(root, 'dist');
  for (const rel of walk(dist)) {
    if (rel.startsWith('assets/')) {
      if (/\.html?$/i.test(rel)) errors.push(`dist/${rel}: HTML under dist/assets/ (W2-5)`);
      continue;
    }
    if (rel === 'sw.js' || rel === '_headers') continue;
    if (!STATIC_EXT.has(extname(rel).toLowerCase())) {
      errors.push(`dist/${rel}: outside dist/assets/ only static file types, sw.js and _headers are allowed (W2-5)`);
    }
  }
  return errors;
}

// CL-3: the Vite page entries. This mirrors the discovery in vite.config.ts (discoverPages): every index.html and
// 404.html under the repository, except the folders in its SKIP_DIRS. A unit test pins this mirror against the real
// config, so a change to one must come with the other. Each entry is written to dist/ at the same relative path.
const VITE_SKIP_DIRS = new Set([
  'node_modules', 'dist', 'docs', 'knowledge', '.claude', 'supabase', 'tests', '.netlify', '.git', 'public', 'scripts',
  'coverage', 'playwright-report', 'test-results', 'src', 'styles',
]);
export function pageEntryPaths(root) {
  const out = new Set();
  const visit = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (VITE_SKIP_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) visit(full);
      else if (entry === 'index.html' || entry === '404.html') out.add(relPosix(root, full));
    }
  };
  visit(root);
  return out;
}

// Folders whose pages must come from a Vite page entry (CL-3). A "/pro/" prefix does not match "/pros/".
const PAGE_ONLY_PREFIXES = ['auth/', 'console/', 'offline/', 'account/', 'pro/'];
export function checkStrayPages(root) {
  const errors = [];
  const dist = join(root, 'dist');
  if (!isDir(dist)) return errors; // checkServiceWorkers reports a missing dist/
  const entries = pageEntryPaths(root);
  for (const rel of walk(dist)) {
    const prefix = PAGE_ONLY_PREFIXES.find((p) => rel.startsWith(p));
    if (prefix && !entries.has(rel)) {
      errors.push(`dist/${rel}: under /${prefix} but not the output of a Vite page entry (CL-3)`);
    }
  }
  return errors;
}

export function checkBuild(root) {
  const graph = checkModuleGraph(root);
  const errors = [
    ...graph.errors,
    ...checkServiceWorkers(root),
    ...checkConfig(root),
    ...checkNoAgentBundle(root),
    ...checkDistLayout(root),
    ...checkStrayPages(root),
  ];
  return { errors, modules: graph.modules };
}

function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--root');
  const root = i >= 0 ? resolve(args[i + 1]) : resolve(HERE, '..');
  const { errors, modules } = checkBuild(root);
  if (errors.length > 0) {
    console.error(`check-module-graph: ${errors.length} problem(s):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`check-module-graph: OK (${modules} modules in the sign-in and console graphs; one service worker; no agent bundle in dist/)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
