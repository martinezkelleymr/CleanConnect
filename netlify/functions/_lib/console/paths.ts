// The canonical path policy for propose_change and Approve (docs/04-agent-console.md section 3.6, docs/06 section 12,
// llm-safety skill). The model's output is untrusted (OWASP LLM01): every path is checked when a proposal is saved
// AND again at commit. Deny always wins over allow.
//
// Canonical copy: knowledge/agent-console-engineer/examples/02-path-policy.mjs. Keep the lists identical; a unit test
// (tests/unit/console-paths.test.ts) writes them out again so a change here must be a change there too.
// Known drift (2026-12-10): this file adds docs/06-security.md (O6, lead decision) and the docs/06 section 19 denies
// (T1 to T4); agent-builder updates the knowledge example, the llm-safety skill and docs/04 section 3.6 to match.
// "dir/**/*.ext" matches the extension at any depth below dir.
//
// Glob rules (gitignore-like):
//   - "dir/**"       anchored at the repo root: everything under dir.
//   - a pattern with another "/" in it is anchored at the repo root ("docs/decisions.md").
//   - a bare name ("CLAUDE.md", ".env*", "*.config.{js,mjs,cjs,ts}", "**/_headers") matches a path segment at ANY
//     depth, so "src/CLAUDE.md" (Claude Code loads nested CLAUDE.md files) is denied.
//   - a leading "/" anchors a bare pattern to the root ("/*.html" = top-level html files only).
//   - "*" does not cross "/"; "{a,b}" is a choice.
// Deny globs match case-insensitively (".CLAUDE/x" and "Netlify/x" are protected on case-insensitive file systems);
// allow globs are case-sensitive.

// W2-5 / CL-3 (Argus, 2026-12-10): public/ is an allow-list of static file types (raster images, icons, fonts, the
// manifest, txt), not "everything except scripts". No .html, .htm, .xhtml, .svg or .xml: each can carry script when
// served from our origin. The script deny below stays as a second line.
export const PUBLIC_STATIC_GLOB = 'public/**/*.{png,jpg,jpeg,gif,webp,avif,ico,woff,woff2,ttf,otf,webmanifest,txt}';
export const ALLOW_GLOBS: readonly string[] = ['src/**', PUBLIC_STATIC_GLOB, '/*.html', 'styles/**', 'docs/**', 'tests/**'];

export const DENY_GLOBS: readonly string[] = [
  // Repo and agent files
  '.github/**', '.claude/**', 'knowledge/**', 'CLAUDE.md',
  // CL-2 (Argus): a `.claude` segment and CLAUDE*.md (CLAUDE.local.md...) at ANY depth; Claude Code loads nested ones.
  '.claude', 'CLAUDE*.md', 'docs/decisions.md', 'docs/adr/**', '.env*',
  // Netlify and server code (this covers netlify/functions/_lib/guard.ts and these console libraries)
  'netlify.toml', 'netlify/**', '**/_headers', '**/_redirects', 'public/sw.js',
  // Console and shared code
  'console.html', 'src/console/**', 'shared/**',
  // Sign-in code (decided by Argus, docs/06 section 16: the client factory, PKCE flow, redirect URLs, callback, reset)
  'src/auth/**',
  // Build and dependencies
  'vite.config.*', '*.config.{js,mjs,cjs,ts}', 'tsconfig*.json',
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'scripts/**',
  // Database (migrations, RLS and grants go through supabase-integration-expert and Git, never through the console)
  'supabase/**',
  // O6, decided by the lead 2026-12-10 (relayed by the orchestrator): the security doc that defines this policy.
  'docs/06-security.md',
  // docs/06 section 19 (Argus, 2026-12-10), findings T1 to T4, rows PP2, PP3, PP5, PP6:
  // T1/PP5: the sign-in pages' import graph. The page HTML folders, their controllers and the shared modules they
  // load (src/main.ts, src/i18n/*.ts, src/pages/_ui.ts, src/pages/shell.ts: the header loaded on every page from
  // src/main.ts, which reads the session key and imports the auth flows). JSON string catalogs (src/i18n/*.json) stay allowed: data
  // shown with textContent. A unit test walks the real import graph so this list cannot silently drift.
  'auth/**', 'console/**',
  'src/main.ts', 'src/i18n/*.ts', 'src/pages/_ui.ts', 'src/pages/shell.ts',
  'src/pages/{login,signup,forgot,reset,callback,check-email,mfa,mfa-enroll}.ts',
  // W2-3 (Argus, 2026-12-10): the account page controller is a sign-in page entry too (MFA, sign-out everywhere).
  'src/pages/account.ts',
  // T2/PP2/PP3: no script under public/ (served from the root: a root-scope service worker) and the worker source.
  'public/**/*.{js,mjs,cjs}', 'src/pwa/**',
  // Piper, 2026-12-10: the offline fallback page folder (served by the service worker).
  'offline/**',
  // T4/PP2: app-association files tie our origin to an app.
  'public/.well-known/**',
  // CL-3 (Argus): public/ folders that shadow the sign-in, console, offline, account and pro pages.
  'public/auth/**', 'public/console/**', 'public/offline/**', 'public/account/**', 'public/pro/**',
  // T3/PP6: the build's secret scan gate (scripts/** is already denied above).
  'tests/secret-scan.mjs',
];

export const LIMITS = {
  maxPathChars: 300,
  maxFiles: 20,
  /** Total bytes of new content per proposal (200 KB). */
  maxProposalBytes: 200_000,
} as const;

export type PathError =
  | 'invalid path'
  | 'absolute or malformed path'
  | 'encoded characters'
  | 'path traversal'
  | 'path is protected'
  | 'path is outside the allow-list';

const esc = (t: string) => t.replace(/[.+^$()|[\]\\?]/g, '\\$&');

function globToRegExp(glob: string, flags: string, underOnly = false): RegExp {
  const rooted = glob.startsWith('/');
  let g = rooted ? glob.slice(1) : glob;
  const anyDepth = g.startsWith('**/'); // "**/_headers"
  if (anyDepth) g = g.slice(3);
  const dirAll = g.endsWith('/**'); // "dir/**"
  if (dirAll) g = g.slice(0, -3);
  const bare = !rooted && !dirAll && !g.includes('/'); // bare name: a segment at any depth
  let body = '';
  for (let i = 0; i < g.length;) {
    if (g.startsWith('/**/', i)) { body += '/(?:.*/)?'; i += 4; } // "public/**/*.js": any depth below
    else if (g[i] === '*') { body += '[^/]*'; i++; }
    else if (g[i] === '{') {
      const j = g.indexOf('}', i);
      if (j < 0) throw new Error(`bad glob ${glob}`);
      body += `(${g.slice(i + 1, j).split(',').map(esc).join('|')})`;
      i = j + 1;
    } else { body += esc(g[i] as string); i++; }
  }
  const re = bare || anyDepth
    ? `(^|/)${body}(/|$)`
    : dirAll ? `^${body}${underOnly ? '/.+' : '(/.*)?'}$` : `^${body}$`;
  return new RegExp(re, flags);
}

const ALLOW = ALLOW_GLOBS.map((g) => globToRegExp(g, '', true)); // allow: only files UNDER the directory
const DENY = DENY_GLOBS.map((g) => globToRegExp(g, 'i'));

/**
 * Invisible and bidi characters ("Trojan Source", docs/06 X5 and T17): refused in paths, flagged in content.
 * CL-7 (Argus): also U+2028/2029 (line and paragraph separators), U+061C (Arabic letter mark), U+2060 to U+2064, the soft
 * hyphen U+00AD, U+180E, C0 controls other than tab and newline, DEL, and a lone carriage return (not before \n).
 */
// eslint-disable-next-line no-control-regex
export const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u2028\u2029\u061C\u2060-\u2064\u00AD\u180E\x00-\x08\x0B\x0C\x0E-\x1F\x7F]|\r(?!\n)/;

/** The shape checks shared by the write and the read policy. */
function checkShape(path: unknown): PathError | null {
  if (typeof path !== 'string' || path.length === 0 || path.length > LIMITS.maxPathChars) return 'invalid path';
  if (INVISIBLE_RE.test(path) || /[?#]/.test(path)) return 'absolute or malformed path';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(path) || path.includes('\\') || path.startsWith('/')) return 'absolute or malformed path';
  if (!isWellFormed(path) || path !== path.normalize('NFKC')) return 'absolute or malformed path'; // fullwidth dots, lone surrogates
  if (/%[0-9a-f]{2}/i.test(path)) return 'encoded characters'; // %2e, %2f, %5c, %00, %25...
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return 'path traversal';
  if (segments.some((s) => /[. ]$/.test(s))) return 'absolute or malformed path'; // "x." and "x " alias "x" on Windows
  return null;
}

/** null when the path may be written (propose_change, Approve); otherwise the reason. */
export function checkPath(path: unknown): PathError | null {
  const shape = checkShape(path);
  if (shape) return shape;
  const p = path as string;
  if (DENY.some((re) => re.test(p))) return 'path is protected';
  if (!ALLOW.some((re) => re.test(p))) return 'path is outside the allow-list';
  return null;
}

// Read policy for the read_file / list_files tools (docs/06 section 19, row P6): the write allow-list plus read-only
// supabase/migrations/** and .env.example. Never other .env* files, node_modules, dist or .git. Denied-for-write
// code such as src/auth/** stays readable: agents need to understand it to propose safe changes elsewhere.
export const READ_ALLOW_GLOBS: readonly string[] = [...ALLOW_GLOBS, 'supabase/migrations/**', '/.env.example'];
export const READ_DENY_GLOBS: readonly string[] = ['node_modules', '/dist/**', '.git', '.env', '.env.*'];
const READ_ALLOW = READ_ALLOW_GLOBS.map((g) => globToRegExp(g, '', true));
const READ_DENY = READ_DENY_GLOBS.map((g) => globToRegExp(g, 'i'));

export const READ_LIMITS = { maxFileBytes: 100_000, maxJobBytes: 2_000_000 } as const;

/** null when the path may be read by an agent tool; otherwise the reason. */
export function checkReadPath(path: unknown): PathError | null {
  const shape = checkShape(path);
  if (shape) return shape;
  const p = path as string;
  if (p !== '.env.example' && READ_DENY.some((re) => re.test(p))) return 'path is protected';
  if (!READ_ALLOW.some((re) => re.test(p))) return 'path is outside the allow-list';
  return null;
}

/** Each segment URL-encoded, for a GitHub Contents API URL (row P6: "src/a b.ts" → "src/a%20b.ts"). */
export function encodePathForUrl(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** True when the string has no lone UTF-16 surrogate, so it encodes to valid UTF-8 (String#isWellFormed is ES2024). */
export function isWellFormed(s: string): boolean {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
}

export type FileAction = 'create' | 'update' | 'delete';

export interface ProposedFile {
  path: string;
  action: FileAction;
  /** Full new content (UTF-8 text). Empty for delete. */
  content: string;
}

const textEncoder = new TextEncoder();
export const utf8Bytes = (s: string) => textEncoder.encode(s).length;

/**
 * Validates a whole proposal's files: count, every path, duplicates (case-insensitive: "src/A.js" and "src/a.js"
 * collide on macOS/Windows), UTF-8 text without NUL, and the 200 KB total. Returns a list of errors (empty = valid).
 * Error strings name the path and reason only; they are safe to return to the model as a tool_result.
 */
export function checkFiles(files: unknown): string[] {
  if (!Array.isArray(files) || files.length === 0 || files.length > LIMITS.maxFiles) return ['1 to 20 files required'];
  const errors: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const f of files as Array<Record<string, unknown> | null>) {
    const path = f?.path;
    const shown = typeof path === 'string' ? path.slice(0, LIMITS.maxPathChars) : String(path);
    const err = checkPath(path);
    if (err) errors.push(`${shown}: ${err}`);
    const key = String(path).toLowerCase();
    if (seen.has(key)) errors.push(`${shown}: duplicate`);
    seen.add(key);
    const action = f?.action;
    if (action !== 'create' && action !== 'update' && action !== 'delete') {
      errors.push(`${shown}: action must be create, update or delete`);
      continue;
    }
    const content = f?.content;
    if (action === 'delete') {
      if (content !== undefined && content !== '') errors.push(`${shown}: content must be empty for delete`);
      continue;
    }
    if (typeof content !== 'string') errors.push(`${shown}: content missing`);
    else if (content.includes('\0') || !isWellFormed(content)) errors.push(`${shown}: binary or non-UTF-8 content`);
    else total += utf8Bytes(content);
  }
  if (total > LIMITS.maxProposalBytes) errors.push('proposal too large (200 KB limit)');
  return errors;
}

export interface TreeEntry {
  path: string;
  mode: '100644';
  type: 'blob';
  content?: string;
  sha?: null;
}

/**
 * Git tree entries for a commit. The mode is ALWAYS 100644 (a regular, non-executable file): any `mode` or `type`
 * the model or client supplies is ignored, so a proposal can never create a symlink (120000), an executable (100755)
 * or a submodule (160000). Validates the whole proposal again first (the commit-time check).
 */
export function toTreeEntries(files: readonly ProposedFile[]): TreeEntry[] {
  const errors = checkFiles(files);
  if (errors.length) throw new PathPolicyError(errors);
  return files.map((f) => (f.action === 'delete'
    ? { path: f.path, mode: '100644', type: 'blob', sha: null }
    : { path: f.path, mode: '100644', type: 'blob', content: f.content }));
}

export class PathPolicyError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super('Rejected: ' + errors.join('; '));
    this.name = 'PathPolicyError';
    this.errors = errors;
  }
}
