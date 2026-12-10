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

export default defineConfig({
  root,
  define: defines,
  // No env-prefixed values reach import.meta.env: the sentinel prefix matches nothing and no .env file is read (docs/06 §18 B1).
  envPrefix: '__CC_NO_CLIENT_ENV__',
  envDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    cssCodeSplit: false,
    assetsDir: 'assets',
    rollupOptions: {
      input: inputs,
    },
  },
});
