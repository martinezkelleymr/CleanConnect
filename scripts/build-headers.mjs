// Writes dist/_headers with the Content-Security-Policy for this build context.
// The CSP names exactly one Supabase host: the one in SUPABASE_URL for this Netlify context.
// Never *.supabase.co. Without SUPABASE_URL, connect-src is 'self' only (the page shows "not available").
// Runs after `vite build` (see package.json "build"). Reads no secret.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
// --root <repo> is for the unit tests (a fixture tree); the build uses the repository itself.
const rootArgIndex = process.argv.indexOf('--root');
const repoRoot = rootArgIndex >= 0 ? process.argv[rootArgIndex + 1] : join(here, '..');
const dist = join(repoRoot, 'dist');
if (!existsSync(dist)) {
  console.error('build-headers: dist/ is missing; run vite build first.');
  process.exit(1);
}

const raw = (process.env.SUPABASE_URL ?? '').trim();
let supabaseOrigin = null;
if (raw !== '') {
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail('SUPABASE_URL is not a URL.');
  }
  if (url.protocol !== 'https:') fail('SUPABASE_URL must use https.');
  if (url.username || url.password || url.port || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    fail('SUPABASE_URL must be the bare project origin (no path, query, port or credentials).');
  }
  const host = url.hostname;
  // One DNS name only: no wildcard, no IP, no bare or wildcard *.supabase.co.
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || host.includes('*') || host === 'supabase.co') {
    fail('SUPABASE_URL host is not an allowed DNS name.');
  }
  supabaseOrigin = `https://${host}`;
}

function fail(msg) {
  console.error(`build-headers: ${msg}`);
  process.exit(1);
}

const connectSrc = supabaseOrigin
  ? `'self' ${supabaseOrigin} ${supabaseOrigin.replace(/^https:/, 'wss:')}`
  : `'self'`;
const imgSrc = supabaseOrigin ? `'self' data: blob: ${supabaseOrigin}` : `'self' data:`;

// No Stripe.js, no Turnstile, no service worker in this wave: add their hosts only when those features land.
const csp = [
  `default-src 'self'`,
  `script-src 'self'`,
  `style-src 'self'`,
  `img-src ${imgSrc}`,
  `font-src 'self'`,
  `connect-src ${connectSrc}`,
  `manifest-src 'self'`,
  `worker-src 'self'`,
  `object-src 'none'`,
  `base-uri 'self'`,
  `form-action 'self'`,
  `frame-ancestors 'none'`,
  `frame-src 'none'`,
].join('; ');

// Agent Console (X3): the same per-context CSP plus Trusted Types. With `trusted-types 'none'` no policy can be
// created, and `require-trusted-types-for 'script'` makes any HTML sink (innerHTML, insertAdjacentHTML ...) throw in
// Chromium. Linus's console UI therefore uses only textContent and DOM APIs.
// frame-ancestors 'none' is already in the base policy, so it is not repeated.
const consoleCsp = [csp, `require-trusted-types-for 'script'`, `trusted-types 'none'`].join('; ');

// Only Content-Security-Policy lives here. Every other header is in netlify.toml, so no header name is set twice.
const out = `/*\n  Content-Security-Policy: ${csp}\n\n/console/*\n  Content-Security-Policy: ${consoleCsp}\n`;
writeFileSync(join(dist, '_headers'), out, 'utf8');
console.log(`build-headers: wrote dist/_headers (connect-src ${supabaseOrigin ? 'one Supabase host' : "'self' only"})`);
