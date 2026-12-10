#!/usr/bin/env node
// Build checks for the console, the sign-in pages and the service worker (owner: Nell).
// Runs after `vite build`, stamp-sw and build-headers (see package.json "build"). It reads no secret.
//
// (a) Service worker (PP3, W1): exactly one worker, dist/sw.js; `serviceWorker.register(` only in src/pwa/register.ts;
//     no Service-Worker-Allowed header anywhere; netlify.toml sets no-cache for /sw.js and /offline/*.
// (b) Module graph (PP4, PP5): the static import closure of the sign-in page entries and of src/console/** may contain
//     only the console-denied set (src/auth/**, src/pages/**, src/pwa/**, src/main.ts, src/i18n/index.ts and its JSON
//     catalogs, src/console/**) and npm packages. Dynamic imports with a literal path are followed too; a non-literal
//     import() or import.meta.glob is refused, because it cannot be checked.
// (c) A1: dist/ holds no agents.json and no _generated/ folder.
// (d) X3: dist/_headers has the /console/* block with Trusted Types.
//
// Usage: node scripts/check-module-graph.mjs [--root <repo>]
// This is a line-based scanner, not a full parser. It is a build gate for this repository's own code, not a sandbox.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

// The console-denied set: the paths agents may not edit (docs/06 section 19, PP2 to PP5). A module outside it
// must not be reachable from the sign-in pages or the console.
export function isConsoleDenied(rel) {
  if (rel.startsWith('src/auth/')) return true;
  if (rel.startsWith('src/pages/')) return true;
  if (rel.startsWith('src/pwa/')) return true;
  if (rel === 'src/main.ts') return true;
  if (rel === 'src/i18n/index.ts' || /^src\/i18n\/[^/]+\.json$/.test(rel)) return true;
  if (rel.startsWith('src/console/')) return true;
  return false;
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

export function checkModuleGraph(root) {
  const errors = [];
  const entries = [];
  for (const e of AUTH_ENTRIES) {
    if (isFile(join(root, e))) entries.push(e);
    else errors.push(`auth page entry ${e} is missing (update AUTH_ENTRIES if the page moved)`);
  }
  for (const rel of walk(join(root, 'src/console'), root)) {
    if (ENTRY_EXT.test(rel)) entries.push(rel);
  }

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
    if (!isConsoleDenied(rel)) {
      errors.push(`${chain.join(' -> ')}: ${rel} is outside the console-denied set`);
      continue;
    }
    const text = stripComments(readFileSync(join(root, rel), 'utf8'));
    const scan = scanSpecifiers(text);
    if (scan.importGlob) errors.push(`${rel}: import.meta.glob cannot be checked in the console or auth graph`);
    if (scan.nonLiteralDynamic) errors.push(`${rel}: a non-literal import() cannot be checked in the console or auth graph`);
    for (const spec of scan.specs) {
      const target = resolveSpec(root, rel, spec);
      if (target === null) continue; // npm package
      if (target === undefined) {
        errors.push(`${rel}: cannot resolve '${spec}'`);
        continue;
      }
      if (!chains.has(target)) {
        chains.set(target, [...chain, target]);
        queue.push(target);
      }
    }
  }
  return { errors, modules: chains.size };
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
  }

  const headers = join(root, 'dist', '_headers');
  if (!isFile(headers)) {
    errors.push('dist/_headers is missing (build-headers did not run)');
  } else {
    const h = readFileSync(headers, 'utf8');
    if (/service-worker-allowed/i.test(h)) errors.push('dist/_headers sets Service-Worker-Allowed (W1 forbids it)');
    const at = h.indexOf('/console/*');
    if (at < 0) {
      errors.push('dist/_headers has no /console/* block (X3)');
    } else {
      const block = h.slice(at);
      if (!block.includes("require-trusted-types-for 'script'") || !block.includes("trusted-types 'none'")) {
        errors.push("dist/_headers /console/* block lacks require-trusted-types-for 'script' and trusted-types 'none' (X3)");
      }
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

export function checkBuild(root) {
  const graph = checkModuleGraph(root);
  const errors = [
    ...graph.errors,
    ...checkServiceWorkers(root),
    ...checkConfig(root),
    ...checkNoAgentBundle(root),
  ];
  return { errors, modules: graph.modules };
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const args = process.argv.slice(2);
  const i = args.indexOf('--root');
  const root = i >= 0 ? resolve(args[i + 1]) : resolve(here, '..');
  const { errors, modules } = checkBuild(root);
  if (errors.length > 0) {
    console.error(`check-module-graph: ${errors.length} problem(s):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`check-module-graph: OK (${modules} modules in the console and sign-in graphs; one service worker; no agent bundle in dist/)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
