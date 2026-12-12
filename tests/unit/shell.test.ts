import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const root = path.resolve(__dirname, '../..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');
const PAGES = ['index.html', '404.html', 'account/index.html', 'book/index.html', 'bookings/index.html', 'how-it-works/index.html',
  'resources/index.html', 'guide/index.html', 'pros/index.html', 'services/index.html',
  ...['callback', 'check-email', 'forgot', 'login', 'reset', 'signup'].map((n) => `auth/${n}/index.html`)];

const block = (html: string, tag: string) => html.match(new RegExp(`<${tag} class="site-${tag}">[\\s\\S]*?</${tag}>`))?.[0] ?? '';

describe('shared header and footer markup', () => {
  const canon = read('index.html');
  it.each(PAGES)('%s carries the same header and footer as the home page', (p) => {
    const html = read(p);
    expect(block(html, 'header')).toBe(block(canon, 'header'));
    expect(block(html, 'footer')).toBe(block(canon, 'footer'));
  });
  it('the header ships the toggle hidden and never contains the Agents link', () => {
    const h = block(canon, 'header');
    expect(h).toMatch(/class="nav-toggle" hidden/);
    expect(h).not.toMatch(/console|agents/i);
  });
});

describe('keys used by the shell and the new pages exist in EN and ES', () => {
  const flat = (l: string) => JSON.parse(read(`src/i18n/${l}.json`)) as Record<string, string>;
  const en = flat('en');
  const es = flat('es');
  const keys = new Set<string>();
  for (const p of PAGES) {
    const html = read(p);
    for (const m of html.matchAll(/data-(?:i18n|mailto-i18n)="([^"]+)"/g)) keys.add(m[1]!);
    for (const m of html.matchAll(/data-i18n-attr="([^"]+)"/g)) for (const pair of m[1]!.split(';')) keys.add(pair.split(':')[1]!.trim());
  }
  for (const f of ['src/pages/shell.ts', 'src/pages/guide.ts', 'src/pwa/install.ts', 'src/pwa/register.ts']) {
    for (const m of read(f).matchAll(/\bt\(\s*'([a-z][A-Za-z0-9.]+)'/g)) keys.add(m[1]!);
  }
  for (const k of ['nav.menu.open', 'nav.menu.close', 'nav.agents', 'nav.account', 'nav.login']) keys.add(k);
  it('no key is missing', () => {
    const missing = [...keys].filter((k) => !(k in en) || !(k in es)).sort();
    expect(missing).toEqual([]);
  });
});

describe('guide env names', () => {
  it('match .env.example exactly', () => {
    const example = read('.env.example');
    const names = [...read('guide/index.html').matchAll(/<code lang="en">([A-Z_]+)<\/code>/g)].map((m) => m[1]!);
    expect(names).toEqual(['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'CONSOLE_ENABLED', 'CONSOLE_COOKIE_SECRET',
      'ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'GITHUB_REPO', 'JOB_SIGNING_SECRET', 'CONSOLE_DAILY_BUDGET_CENTS']);
    for (const n of names) expect(example).toMatch(new RegExp(`^${n}=`, 'm'));
    // The console password is gone: no guide row and no .env.example entry.
    expect(example).not.toMatch(/^CONSOLE_PASSWORD_HASH=/m);
    expect(existsSync(path.join(root, 'guide/index.html'))).toBe(true);
  });
});

// ---- behavior: the Agents link is added by script, only for super_admin ----
const state = { user: null as null | { id: string }, role: 'user' };
vi.mock('../../src/auth/config', () => ({ isAuthConfigured: () => true }));
vi.mock('../../src/auth/flows', () => ({
  getSessionUser: async () => state.user,
  onAuthChange: () => () => undefined,
}));
vi.mock('../../src/auth/profile', () => ({ getProfile: async () => (state.user ? { role: state.role } : null) }));

async function boot(): Promise<void> {
  vi.resetModules();
  document.documentElement.innerHTML = `<head></head><body>${block(read('index.html'), 'header')}</body>`;
  const { initShell } = await import('../../src/pages/shell');
  initShell(() => undefined);
  await vi.waitFor(() => expect(document.querySelector('.header-auth')?.hasAttribute('aria-busy')).toBe(false));
}

describe('header script', () => {
  beforeEach(() => localStorage.clear());

  it('signed out: Log in, no Agents link, toggle wired', async () => {
    state.user = null;
    await boot();
    expect(document.querySelector('[data-agents-link]')).toBeNull();
    expect(document.querySelector('.header-auth a')?.getAttribute('href')).toBe('/auth/login/');
    const t = document.querySelector<HTMLButtonElement>('.nav-toggle')!;
    expect(t.hidden).toBe(false);
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(t.getAttribute('aria-controls')).toBe('nav-panel');
    t.click();
    expect(t.getAttribute('aria-expanded')).toBe('true');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(t.getAttribute('aria-expanded')).toBe('false');
  });

  it('signed in as a normal user: Your account, no Agents link', async () => {
    localStorage.setItem('sb-abc-auth-token', '{}');
    state.user = { id: 'u1' };
    state.role = 'user';
    await boot();
    expect(document.querySelector('.header-auth a')?.getAttribute('href')).toBe('/account/');
    expect(document.querySelector('[data-agents-link]')).toBeNull();
  });

  it('signed in as super_admin: Agents link added after Resources', async () => {
    localStorage.setItem('sb-abc-auth-token', '{}');
    state.user = { id: 'u1' };
    state.role = 'super_admin';
    await boot();
    const links = [...document.querySelectorAll('.site-nav a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/pros/', '/services/', '/how-it-works/', '/resources/', '/console/']);
  });
});

describe('D14: the authenticator pages are gone and old links go to the console', () => {
  it('no /auth/mfa page, controller or auth module remains', () => {
    for (const p of ['auth/mfa/index.html', 'auth/mfa/enroll/index.html', 'src/pages/mfa.ts', 'src/pages/mfa-enroll.ts', 'src/auth/mfa.ts']) {
      expect(existsSync(path.join(root, p)), p).toBe(false);
    }
  });

  it('netlify.toml redirects /auth/mfa and everything under it to /console/ (301)', () => {
    const toml = read('netlify.toml');
    for (const from of ['/auth/mfa', '/auth/mfa/*']) {
      const block = new RegExp(`\\[\\[redirects\\]\\]\\s+from = "${from.replace(/[*/]/g, '\\$&')}"\\s+to = "/console/"\\s+status = 301`);
      expect(toml, from).toMatch(block);
    }
  });
});
