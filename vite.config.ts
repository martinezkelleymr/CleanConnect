import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

// Folders that never hold a page that ships.
const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'docs', 'knowledge', '.claude', 'supabase', 'tests', '.netlify', '.git', 'public', 'scripts',
  // tool output folders must never ship (docs/06 §18 B5)
  'coverage', 'playwright-report', 'test-results', 'src', 'styles',
]);

// Pages: the root index.html and 404.html, plus every index.html under any folder (auth/, account/, ...).
// New pages need no change here.
function discoverPages(dir: string, out: Record<string, string>): Record<string, string> {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      discoverPages(full, out);
      continue;
    }
    if (entry === 'index.html' || entry === '404.html') {
      const rel = relative(root, full).split(sep).join('/');
      // Key: 'index' for the root page, 'auth/login/index' for nested ones (keeps pretty URLs).
      out[rel.replace(/\.html$/, '')] = full;
    }
  }
  return out;
}

const inputs = discoverPages(root, {});
if (!inputs['index']) {
  throw new Error('vite.config.ts: no root index.html found; the build needs at least the home page.');
}

// The only four values that reach the browser bundle. No VITE_ prefix, no envPrefix.
const browserValue = (name: string): string => JSON.stringify(process.env[name] ?? '');

// Vite already inlines import.meta.env.MODE/BASE_URL/PROD/DEV; those hold no secret.
// Nothing else from process.env is exposed to the client.
const defines = {
  __SUPABASE_URL__: browserValue('SUPABASE_URL'),
  __SUPABASE_PUBLISHABLE_KEY__: browserValue('SUPABASE_PUBLISHABLE_KEY'),
  __STRIPE_PUBLISHABLE_KEY__: browserValue('STRIPE_PUBLISHABLE_KEY'),
  __VAPID_PUBLIC_KEY__: browserValue('VAPID_PUBLIC_KEY'),
};

// W2-4 (Argus): console/index.html carries a meta CSP equal to the /console/* header policy minus frame-ancestors.
// Its connect-src names the one Supabase origin of this build, the same value scripts/build-headers.mjs derives from
// SUPABASE_URL. The page holds the token __CC_SUPABASE_ORIGIN__; it becomes " https://<ref>.supabase.co", or nothing
// when SUPABASE_URL is unset or not a bare https origin (connect-src stays 'self', as in the header).
const SUPABASE_ORIGIN_TOKEN = /\s*__CC_SUPABASE_ORIGIN__/g;
function supabaseOriginForCsp(): string {
  const raw = (process.env.SUPABASE_URL ?? '').trim();
  if (!raw) return '';
  let url: URL;
  try { url = new URL(raw); } catch { return ''; }
  const bare = url.protocol === 'https:' && !url.username && !url.password && !url.port && (url.pathname === '/' || url.pathname === '')
    && !url.search && !url.hash;
  const host = url.hostname;
  if (!bare || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || host === 'supabase.co') return '';
  return ` https://${host}`;
}
const consoleCspPlugin = {
  name: 'cc-console-csp-origin',
  transformIndexHtml: (html: string) => html.replace(SUPABASE_ORIGIN_TOKEN, supabaseOriginForCsp()),
};

export default defineConfig({
  root,
  define: defines,
  plugins: [consoleCspPlugin],
  // No env-prefixed values reach import.meta.env: the sentinel prefix matches nothing and no .env file is read (docs/06 §18 B1).
  envPrefix: '__CC_NO_CLIENT_ENV__',
  envDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    cssCodeSplit: true, // per-page CSS: /console/ loads only src/console/console.css (PP4), the site pages only styles/
    assetsDir: 'assets',
    rollupOptions: {
      input: inputs,
    },
  },
});
