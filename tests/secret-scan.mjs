#!/usr/bin/env node
// CI secret scan (docs/03 section 4, decision D6). Usage: node tests/secret-scan.mjs [dir ...]
// With no arguments it scans the tracked files of the repository (git ls-files) and dist/ if present.
// Rule 1: secret VALUE shapes fail everywhere, with no path exceptions.
// Rule 2: the bare names of the Supabase secret and service-role keys fail outside the allow-list.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const VALUE_RULES = [
  ['sb_secret_ (Supabase secret key)', /sb_secret_[A-Za-z0-9_-]{20,}/],
  ['sbp_ (Supabase Management API token)', /sbp_[A-Za-z0-9]{20,}/],
  ['sk-ant- (Anthropic key)', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['github_pat_ (GitHub token)', /github_pat_[A-Za-z0-9_]{20,}/],
  ['ghp_ (GitHub token)', /ghp_[A-Za-z0-9]{30,}/],
  // OAuth, user-to-server, server-to-server and refresh tokens. The lookbehind keeps a long identifier that merely
  // ends in these letters (for example a snake_case name) from matching; a real token is never glued to a letter.
  ['gho_/ghu_/ghs_/ghr_ (GitHub OAuth, user, server, refresh token)', /(?<![A-Za-z0-9])gh[ousr]_[A-Za-z0-9]{30,}/],
  ['sk_live_/sk_test_ (Stripe secret key)', /sk_(?:live|test)_[A-Za-z0-9]{20,}/],
  ['rk_live_/rk_test_ (Stripe restricted key)', /rk_(?:live|test)_[A-Za-z0-9]{20,}/],
  ['whsec_ (Stripe webhook secret)', /whsec_[A-Za-z0-9]{20,}/],
  ['PEM private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['JWT-like token', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
];

export const NAME_RE = /SUPABASE_(?:SECRET_KEY|SERVICE_ROLE_KEY)/;

const NAME_ALLOW = [/^docs\//, /^\.claude\//, /^knowledge\//, /^CLAUDE\.md$/];

/** Rule 2 allow-list. `.env.example` is allowed only on comment lines. */
export function nameAllowed(relPath, line) {
  const p = relPath.split(path.sep).join('/');
  if (NAME_ALLOW.some((re) => re.test(p))) return true;
  if (p === '.env.example') return line.trimStart().startsWith('#');
  return false;
}

const SKIP_DIRS = new Set(['node_modules', '.git']);
const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.pdf', '.zip', '.gz', '.mp4']);

/** Pure: scan one file's text. Returns [{ file, line, rule }]. */
export function scanText(relPath, text) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const [rule, re] of VALUE_RULES) {
      if (re.test(line)) findings.push({ file: relPath, line: i + 1, rule });
    }
    if (NAME_RE.test(line) && !nameAllowed(relPath, line)) {
      findings.push({ file: relPath, line: i + 1, rule: 'forbidden Supabase secret/service-role key name outside allow-list (D6)' });
    }
  });
  return findings;
}

function walk(dir, base, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, base, out);
    else out.push(path.relative(base, full));
  }
  return out;
}

function trackedFiles(cwd) {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd, maxBuffer: 64 * 1024 * 1024 }).toString('utf8');
  return out.split('\0').filter(Boolean);
}

export function scanFiles(base, files) {
  const findings = [];
  for (const rel of files) {
    if (BINARY_EXT.has(path.extname(rel).toLowerCase())) continue;
    const full = path.join(base, rel);
    if (!existsSync(full) || !statSync(full).isFile()) continue;
    const buf = readFileSync(full);
    if (buf.includes(0)) continue; // binary
    findings.push(...scanText(rel, buf.toString('utf8')));
  }
  return findings;
}

/** Scan the repo's tracked files. Untracked dirs listed in `extra` (e.g. dist) are scanned in full, with no allow-list. */
export function scanTarget(arg, cwd) {
  const abs = path.resolve(cwd, arg);
  if (arg === '.' ) {
    let files;
    try { files = trackedFiles(abs); } catch { files = walk(abs, abs); }
    return scanFiles(abs, files);
  }
  if (!existsSync(abs)) return [{ file: arg, line: 0, rule: `path does not exist: ${arg}` }];
  // A directory such as dist/: every file, paths reported relative to the repo root so no allow-list applies.
  const files = walk(abs, abs);
  return scanFiles(abs, files).map((f) => ({ ...f, file: path.join(arg, f.file) }));
}

function main() {
  const cwd = process.cwd();
  const args = process.argv.slice(2);
  const targets = args.length ? args : ['.', ...(existsSync(path.join(cwd, 'dist')) ? ['dist'] : [])];
  const findings = targets.flatMap((t) => scanTarget(t, cwd));
  if (findings.length) {
    console.error(`secret-scan: ${findings.length} finding(s)`);
    for (const f of findings) console.error(`  ${f.file}:${f.line}  ${f.rule}`);
    process.exit(1);
  }
  console.log(`secret-scan: clean (${targets.join(', ')})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
