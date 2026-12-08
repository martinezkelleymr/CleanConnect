// Example 2: server-side path policy for propose_change / Approve.
// The model's output is untrusted (OWASP LLM01), so every path is re-checked here.
export const ALLOW = [/^src\//, /^public\//, /^netlify\/functions\//, /^supabase\/migrations\//, /^docs\//, /^tests\//];
export const DENY = [/^\.claude\//, /^\.github\//, /^netlify\.toml$/, /(^|\/)\.env/, /^knowledge\//,
                     /^netlify\/functions\/console-/, /(^|\/)package(-lock)?\.json$/];
const MAX_FILES = 20, MAX_BYTES = 200_000;

export function checkPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 200) return 'invalid path';
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0')) return 'absolute or malformed path';
  if (path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return 'path traversal';
  if (DENY.some((re) => re.test(path))) return 'path is protected';
  if (!ALLOW.some((re) => re.test(path))) return 'path is outside the allow-list';
  return null;
}

export function checkProposal({ files }) {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) return ['1 to 20 files required'];
  const errors = [];
  const seen = new Set();
  for (const f of files) {
    const err = checkPath(f.path);
    if (err) errors.push(`${f.path}: ${err}`);
    if (seen.has(f.path)) errors.push(`${f.path}: duplicate`);
    seen.add(f.path);
    if (f.action !== 'delete' && (typeof f.content !== 'string' || Buffer.byteLength(f.content) > MAX_BYTES))
      errors.push(`${f.path}: content missing or too large`);
  }
  return errors;
}
