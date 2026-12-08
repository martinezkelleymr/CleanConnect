// Example 2: server-side path policy for propose_change / Approve.
// The model's output is untrusted (OWASP LLM01), so every path is re-checked here: when a
// proposal is saved AND again at commit. Deny always wins over allow.
//
// The two lists below are the CANONICAL lists (also in the llm-safety skill). Keep them identical.
// Glob rules (gitignore-like):
//   - "dir/**"       anchored at the repo root: everything under dir.
//   - a pattern with another "/" in it is anchored at the repo root ("docs/decisions.md").
//   - a bare name ("CLAUDE.md", ".env*", "*.config.{js,mjs,cjs,ts}", "**/_headers") matches a path
//     segment at ANY depth, so "src/CLAUDE.md" (Claude Code loads nested CLAUDE.md files) is denied.
//   - a leading "/" anchors a bare pattern to the root ("/*.html" = top-level html files only).
//   - "*" does not cross "/"; "{a,b}" is a choice.
// Deny globs are matched case-insensitively (so ".CLAUDE/x" and "Netlify/x" are protected on
// case-insensitive file systems); allow globs are case-sensitive.

export const ALLOW_GLOBS = ['src/**', 'public/**', '/*.html', 'styles/**', 'docs/**', 'tests/**'];

export const DENY_GLOBS = [
  // Repo and agent files
  '.github/**', '.claude/**', 'knowledge/**', 'CLAUDE.md', 'docs/decisions.md', 'docs/adr/**', '.env*',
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
];

const MAX_PATH = 300, MAX_FILES = 20, MAX_BYTES = 200_000; // 200 KB per proposal

function globToRegExp(glob, flags, underOnly = false) {
  const rooted = glob.startsWith('/');
  let g = rooted ? glob.slice(1) : glob;
  const dirAll = g.endsWith('/**');                      // "dir/**"
  if (dirAll) g = g.slice(0, -3);
  const anyDepth = g.startsWith('**/');                  // "**/_headers"
  if (anyDepth) g = g.slice(3);
  const bare = !rooted && !dirAll && !g.includes('/');   // bare name: matches a segment at any depth
  const body = g
    .replace(/[.+^$()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\{([^}]*)\}/g, (_, alts) => `(${alts.split(',').join('|')})`);
  const re = (bare || anyDepth) ? `(^|/)${body}(/|$)` : dirAll ? `^${body}${underOnly ? '/.+' : '(/.*)?'}$` : `^${body}$`;
  return new RegExp(re, flags);
}

const ALLOW = ALLOW_GLOBS.map((g) => globToRegExp(g, '', true))   // allow: only files UNDER the directory;
const DENY = DENY_GLOBS.map((g) => globToRegExp(g, 'i'));

export function checkPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH) return 'invalid path';
  if (/[\x00-\x1f\x7f]/.test(path) || path.includes('\\') || path.startsWith('/')) return 'absolute or malformed path';
  if (path !== path.normalize('NFKC')) return 'absolute or malformed path'; // e.g. fullwidth dots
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
