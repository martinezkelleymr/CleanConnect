// Example 2: server-side path policy for propose_change / Approve.
// The model's output is untrusted (OWASP LLM01), so every path is re-checked here: when a
// proposal is saved AND again at commit. Deny always wins over allow.
//
// The two lists below are the CANONICAL lists (also in the llm-safety skill). Keep them identical to
// netlify/functions/_lib/console/paths.ts; tests/unit/console-paths.test.ts (row PP10) compares them.
// Synced 2026-12-10 with paths.ts: the docs/06 section 19 denies (T1 to T4), Piper's PWA denies, O6, W2-3 (src/pages/account.ts),
// CL-2 (nested .claude and CLAUDE*.md), CL-3 (public/ is a static allow-list; public/ folders that shadow pages) and CL-7 (invisible characters).
// Glob rules (gitignore-like):
//   - "dir/**"       anchored at the repo root: everything under dir.
//   - a pattern with another "/" in it is anchored at the repo root ("docs/decisions.md").
//   - a bare name ("CLAUDE.md", ".env*", "*.config.{js,mjs,cjs,ts}", "**/_headers") matches a path
//     segment at ANY depth, so "src/CLAUDE.md" (Claude Code loads nested CLAUDE.md files) is denied.
//   - a leading "/" anchors a bare pattern to the root ("/*.html" = top-level html files only).
//   - "*" does not cross "/"; "{a,b}" is a choice; "dir/**/*.ext" matches the extension at any depth below dir.
// Deny globs are matched case-insensitively (so ".CLAUDE/x" and "Netlify/x" are protected on
// case-insensitive file systems); allow globs are case-sensitive.

// CL-3 (Argus, 2026-12-10): public/ is an allow-list of static file types (raster images, icons, fonts, the manifest,
// txt), not "everything except scripts". No .html, .htm, .xhtml, .svg or .xml: each can carry script when served from
// our origin. The script deny below stays as a second line.
export const PUBLIC_STATIC_GLOB = 'public/**/*.{png,jpg,jpeg,gif,webp,avif,ico,woff,woff2,ttf,otf,webmanifest,txt}';
export const ALLOW_GLOBS = ['src/**', PUBLIC_STATIC_GLOB, '/*.html', 'styles/**', 'docs/**', 'tests/**'];

export const DENY_GLOBS = [
  // Repo and agent files
  '.github/**', '.claude/**', 'knowledge/**', 'CLAUDE.md',
  // CL-2 (Argus): a `.claude` segment and CLAUDE*.md (CLAUDE.local.md...) at ANY depth; Claude Code loads nested ones.
  '.claude', 'CLAUDE*.md', 'docs/decisions.md', 'docs/adr/**', '.env*',
  // Netlify and server code
  'netlify.toml', 'netlify/**', '**/_headers', '**/_redirects', 'public/sw.js',
  // Console and shared code
  'console.html', 'src/console/**', 'shared/**',
  // Sign-in code (decided by Argus: the Supabase client factory, PKCE flow, redirect URLs, callback and reset logic)
  'src/auth/**',
  // Build and dependencies
  'vite.config.*', '*.config.{js,mjs,cjs,ts}', 'tsconfig*.json',
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'scripts/**',
  // Database (migrations, RLS and grants go through Git, never through the console)
  'supabase/**',
  // O6, decided by the lead 2026-12-10: the security doc that defines this policy.
  'docs/06-security.md',
  // docs/06 section 19 (Argus, 2026-12-10), findings T1 to T4:
  // T1/PP5: the sign-in pages' import graph: the page HTML folders, their controllers and the shared modules they
  // load (src/main.ts, src/i18n/*.ts, src/pages/_ui.ts, src/pages/shell.ts). JSON catalogs (src/i18n/*.json) stay allowed.
  'auth/**', 'console/**',
  'src/main.ts', 'src/i18n/*.ts', 'src/pages/_ui.ts', 'src/pages/shell.ts',
  'src/pages/{login,signup,forgot,reset,callback,check-email,mfa,mfa-enroll}.ts',
  // W2-3 (Argus, 2026-12-10): the account page controller is a sign-in page entry too (MFA, sign-out everywhere).
  'src/pages/account.ts',
  // T2/PP2/PP3: no script under public/ (a root-scope service worker) and the worker source.
  'public/**/*.{js,mjs,cjs}', 'src/pwa/**',
  // Piper: the offline fallback page folder (served by the service worker).
  'offline/**',
  // T4/PP2: app-association files tie our origin to an app.
  'public/.well-known/**',
  // CL-3 (Argus): public/ folders that shadow the sign-in, console, offline, account and pro pages.
  'public/auth/**', 'public/console/**', 'public/offline/**', 'public/account/**', 'public/pro/**',
  // T3/PP6: the build's secret scan gate (scripts/** is already denied above).
  'tests/secret-scan.mjs',
];

const MAX_PATH = 300, MAX_FILES = 20, MAX_BYTES = 200_000; // 200 KB per proposal

function globToRegExp(glob, flags, underOnly = false) {
  const rooted = glob.startsWith('/');
  let g = rooted ? glob.slice(1) : glob;
  const anyDepth = g.startsWith('**/');                  // "**/_headers"
  if (anyDepth) g = g.slice(3);
  const dirAll = g.endsWith('/**');                      // "dir/**"
  if (dirAll) g = g.slice(0, -3);
  const bare = !rooted && !dirAll && !g.includes('/');   // bare name: matches a segment at any depth
  const esc = (t) => t.replace(/[.+^$()|[\]\\?]/g, '\\$&');
  let body = '';
  for (let i = 0; i < g.length;) {
    if (g.startsWith('/**/', i)) { body += '/(?:.*/)?'; i += 4; }   // "public/**/*.js": any depth below
    else if (g[i] === '*') { body += '[^/]*'; i++; }
    else if (g[i] === '{') {
      const j = g.indexOf('}', i);
      if (j < 0) throw new Error(`bad glob ${glob}`);
      body += `(${g.slice(i + 1, j).split(',').map(esc).join('|')})`;
      i = j + 1;
    } else { body += esc(g[i]); i++; }
  }
  const re = (bare || anyDepth) ? `(^|/)${body}(/|$)` : dirAll ? `^${body}${underOnly ? '/.+' : '(/.*)?'}$` : `^${body}$`;
  return new RegExp(re, flags);
}

const ALLOW = ALLOW_GLOBS.map((g) => globToRegExp(g, '', true))   // allow: only files UNDER the directory;
const DENY = DENY_GLOBS.map((g) => globToRegExp(g, 'i'));

// Invisible and bidi characters ("Trojan Source", docs/06 X5 and T17): refused in paths.
// CL-7 (Argus): also U+2028/2029, U+061C, U+2060 to U+2064, the soft hyphen, U+180E, C0 controls other than tab and
// newline, DEL, and a lone carriage return (not before \n).
const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u2028\u2029\u061C\u2060-\u2064\u00AD\u180E\x00-\x08\x0B\x0C\x0E-\x1F\x7F]|\r(?!\n)/;

export function checkPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH) return 'invalid path';
  if (INVISIBLE_RE.test(path) || /[?#]/.test(path)) return 'absolute or malformed path';
  if (/[\x00-\x1f\x7f]/.test(path) || path.includes('\\') || path.startsWith('/')) return 'absolute or malformed path';
  if (!path.isWellFormed() || path !== path.normalize('NFKC')) return 'absolute or malformed path'; // fullwidth dots, lone surrogates
  if (/%[0-9a-f]{2}/i.test(path)) return 'encoded characters';              // %2e, %2f, %5c, %00, %25...
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return 'path traversal';
  if (segments.some((s) => /[. ]$/.test(s))) return 'absolute or malformed path'; // "x." and "x " alias "x" on Windows
  if (DENY.some((re) => re.test(path))) return 'path is protected';
  if (!ALLOW.some((re) => re.test(path))) return 'path is outside the allow-list';
  return null;
}

export function checkProposal({ files }) {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) return ['1 to 20 files required'];
  const errors = [];
  const seen = new Set();
  let total = 0;
  for (const f of files) {
    const err = checkPath(f?.path);
    if (err) errors.push(`${f?.path}: ${err}`);
    const key = String(f?.path).toLowerCase();           // "src/A.js" and "src/a.js" collide on macOS/Windows
    if (seen.has(key)) errors.push(`${f?.path}: duplicate`);
    seen.add(key);
    if (f?.action !== 'delete') {
      if (typeof f?.content !== 'string') errors.push(`${f?.path}: content missing`);
      else if (f.content.includes('\0') || !f.content.isWellFormed()) errors.push(`${f.path}: binary or non-UTF-8 content`);
      else total += Buffer.byteLength(f.content);
    }
  }
  if (total > MAX_BYTES) errors.push('proposal too large (200 KB limit)');
  return errors;
}

// Git tree entries for a commit. The mode is ALWAYS 100644 (a regular, non-executable file): any
// `mode` the model or client supplies is ignored, so a proposal can never create a symlink (120000),
// an executable (100755) or a submodule (160000). Validates the whole proposal first.
export function toTreeEntries(files) {
  const errors = checkProposal({ files });
  if (errors.length) throw new Error('Rejected: ' + errors.join('; '));
  return files.map((f) => f.action === 'delete'
    ? { path: f.path, mode: '100644', type: 'blob', sha: null }
    : { path: f.path, mode: '100644', type: 'blob', content: f.content });
}
