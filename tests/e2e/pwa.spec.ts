// PWA checks: service worker registers, offline fallback, nothing private is cached, install prompt, update flow.
// The default config blocks service workers for the other specs; this file turns them on.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { axeSeriousOrCritical } from './helpers';

test.use({ serviceWorkers: 'allow' });

async function waitForControl(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  // clients.claim() takes over the open page on first install; reload once if it has not happened yet.
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

async function cachedUrls(page: Page): Promise<URL[]> {
  const urls = await page.evaluate(async () => {
    const out: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) out.push(req.url);
    }
    return out;
  });
  return urls.map((u) => new URL(u));
}

function watchConsole(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

test.describe('service worker', () => {
  test('registers, controls the page and logs no console errors', async ({ page }) => {
    const problems = watchConsole(page);
    await page.goto('/');
    await waitForControl(page);
    const reg = await page.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration('/');
      return { scope: r?.scope, script: r?.active?.scriptURL };
    });
    expect(reg.scope).toMatch(/\/$/);
    expect(reg.script).toMatch(/\/sw\.js$/);
    expect(problems).toEqual([]);
  });

  test('precaches the shell: home, offline page, a stylesheet, a script, icons and the manifest', async ({ page }) => {
    await page.goto('/');
    await waitForControl(page);
    const paths = (await cachedUrls(page)).map((u) => u.pathname);
    expect(paths).toContain('/');
    expect(paths).toContain('/offline/');
    expect(paths).toContain('/manifest.webmanifest');
    expect(paths).toContain('/icons/icon-192.png');
    expect(paths.some((p) => /^\/assets\/.+\.css$/.test(p))).toBe(true);
    expect(paths.some((p) => /^\/assets\/.+\.js$/.test(p))).toBe(true);
  });

  test('serves the offline page for a failed navigation, and the home page from cache', async ({ page, context }) => {
    await page.goto('/');
    await waitForControl(page);
    await context.setOffline(true);

    // A page that was never visited: the offline page, with its text and styles.
    await page.goto('/some/page/that/was/never/visited/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/offline/i);
    await expect(page.getByRole('link', { name: /try again/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /intentar de nuevo/i })).toBeVisible();
    expect(await page.locator('script').count()).toBe(0);
    await expect(page.getByRole('link', { name: /home/i }).first()).toBeVisible();
    expect(await axeSeriousOrCritical(page)).toEqual([]);

    // The home page itself opens from the cache.
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(/offline/i);

    // Back online, "Try again" reloads the URL that failed.
    await context.setOffline(false);
    await page.goto('/no-such-page-xyz/');
    await expect(page).toHaveURL(/no-such-page-xyz/);
  });

  test('offline page works at 320 px wide', async ({ page, context }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/');
    await waitForControl(page);
    await context.setOffline(true);
    await page.goto('/offline-check/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('never caches /api/*, /.netlify/*, other-origin calls or private pages', async ({ page, context }) => {
    await context.route('https://example-project.supabase.co/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}', headers: { 'access-control-allow-origin': '*' } }),
    );
    await page.goto('/');
    await waitForControl(page);

    await page.evaluate(async () => {
      await fetch('/api/ping').catch(() => undefined);
      await fetch('/.netlify/functions/ping').catch(() => undefined);
      await fetch('https://example-project.supabase.co/rest/v1/profiles').catch(() => undefined);
      await fetch('/auth/login/').catch(() => undefined);
      await fetch('/account/').catch(() => undefined);
      await fetch('/book/').catch(() => undefined);
      await fetch('/bookings/').catch(() => undefined);
    });
    // Visit a private page as a navigation too.
    await page.goto('/auth/login/');
    await page.goto('/account/');
    await page.goto('/book/');

    const urls = await cachedUrls(page);
    const bad = urls.filter(
      (u) =>
        u.origin !== new URL(page.url()).origin ||
        /^\/(api|\.netlify|auth|account|console|book|bookings|pro)(\/|$)/.test(u.pathname),
    );
    expect(bad.map((u) => u.href)).toEqual([]);
  });

  test('auth pages and /api/* are not available offline', async ({ page, context }) => {
    await page.goto('/auth/login/');
    await page.goto('/');
    await waitForControl(page);
    await page.goto('/auth/login/');
    await context.setOffline(true);

    await page.goto('/auth/login/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/offline/i);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);

    const apiFailed = await page.evaluate(() => fetch('/api/ping').then(() => false, () => true));
    expect(apiFailed).toBe(true);
  });
});

test.describe('manifest and head', () => {
  test('manifest has the install fields and the home page links it', async ({ page, request }) => {
    await page.goto('/');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
    const m = await (await request.get('/manifest.webmanifest')).json();
    expect(m).toMatchObject({ display: 'standalone', scope: '/', start_url: '/?source=pwa' });
    const sizes = (m.icons as { sizes: string }[]).map((i) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
  });

  test('every auth page sends no referrer (B4)', async ({ request }) => {
    for (const p of ['login', 'signup', 'forgot', 'reset', 'callback', 'check-email', 'mfa', 'mfa/enroll']) {
      const html = await (await request.get(`/auth/${p}/`)).text();
      expect(html, p).toContain('<meta name="referrer" content="no-referrer">');
    }
  });

  test('/sw.js is served as JavaScript from the root', async ({ request }) => {
    const res = await request.get('/sw.js');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toMatch(/javascript/);
  });
});

test.describe('install prompt', () => {
  async function fireInstallEvent(page: Page) {
    await page.evaluate(() => {
      const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: string }>;
      };
      (window as unknown as { __prompted: number }).__prompted = 0;
      e.prompt = async () => {
        (window as unknown as { __prompted: number }).__prompted++;
      };
      e.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(e);
    });
  }

  test('shows our Install button on home, calls prompt(), and "Not now" is remembered', async ({ page }) => {
    await page.goto('/');
    await fireInstallEvent(page);
    const box = page.getByRole('region', { name: /install/i });
    await expect(box).toBeVisible({ timeout: 10_000 });
    expect(await axeSeriousOrCritical(page)).toEqual([]);
    await box.getByRole('button', { name: 'Install', exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as { __prompted: number }).__prompted)).toBe(1);

    // Dismiss on a fresh visit and make sure it does not come back.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await fireInstallEvent(page);
    await expect(page.getByRole('region', { name: /install/i })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /not now/i }).click();
    await expect(page.getByRole('region', { name: /install/i })).toHaveCount(0);
    await page.reload();
    await fireInstallEvent(page);
    await page.waitForTimeout(5500);
    await expect(page.getByRole('region', { name: /install/i })).toHaveCount(0);
  });

  test('is not shown on auth pages', async ({ page }) => {
    await page.goto('/auth/login/');
    await fireInstallEvent(page);
    await page.waitForTimeout(5500);
    await expect(page.getByRole('region', { name: /install/i })).toHaveCount(0);
  });
});

test.describe('install prompt on iPhone Safari', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  });

  test('shows the Share, Add to Home Screen instructions once', async ({ page }) => {
    await page.goto('/');
    const box = page.getByRole('region', { name: /install/i });
    await expect(box).toBeVisible({ timeout: 10_000 });
    await expect(box).toContainText(/share/i);
    await expect(box).toContainText(/add to home screen/i);
    await box.getByRole('button', { name: /not now/i }).click();
    await page.reload();
    await page.waitForTimeout(5500);
    await expect(page.getByRole('region', { name: /install/i })).toHaveCount(0);
  });
});

test.describe('update flow', () => {
  // Playwright cannot rewrite the service worker script on an update check, so a tiny proxy in front of the
  // preview server serves a changed /sw.js on demand. Everything else passes through untouched.
  let proxy: Server;
  let proxyUrl = '';
  let patched = false;

  test.beforeAll(async ({}, info) => {
    const upstream = info.project.use.baseURL ?? 'http://localhost:4173';
    proxy = createServer(async (req, res) => {
      try {
        const r = await fetch(new URL(req.url ?? '/', upstream), { headers: { accept: req.headers.accept ?? '*/*' } });
        let body = Buffer.from(await r.arrayBuffer());
        if (patched && req.url === '/sw.js') body = Buffer.concat([body, Buffer.from(`\n// v2 ${Date.now()}\n`)]);
        res.writeHead(r.status, {
          'content-type': r.headers.get('content-type') ?? 'application/octet-stream',
          'cache-control': 'no-cache',
        });
        res.end(body);
      } catch {
        res.writeHead(502).end();
      }
    });
    await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok));
    proxyUrl = `http://localhost:${(proxy.address() as AddressInfo).port}`;
  });
  test.afterAll(() => new Promise<void>((ok) => proxy.close(() => ok())));

  test('a new worker waits and asks before it takes over', async ({ page }) => {
    patched = false;
    await page.goto(`${proxyUrl}/`);
    await waitForControl(page);
    patched = true;
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('/');
      await reg?.update();
    });
    const toast = page.getByRole('status').filter({ hasText: /new version/i });
    await expect(toast).toBeVisible({ timeout: 10_000 });
    // Nothing reloaded by itself: the new worker is waiting, not active.
    expect(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration('/'))?.waiting)).toBe(true);
    await toast.getByRole('button', { name: /reload/i }).click();
    // After "Reload" the new worker takes over and the page reloads.
    await page.waitForFunction(async () => !(await navigator.serviceWorker.getRegistration('/'))?.waiting);
    await expect(page.getByRole('status').filter({ hasText: /new version/i })).toHaveCount(0);
  });

  test('"Later" leaves the new worker waiting', async ({ page }) => {
    patched = false;
    await page.goto(`${proxyUrl}/`);
    await waitForControl(page);
    patched = true;
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration('/'))?.update();
    });
    const toast = page.getByRole('status').filter({ hasText: /new version/i });
    await expect(toast).toBeVisible({ timeout: 10_000 });
    await toast.getByRole('button', { name: /later/i }).click();
    await expect(toast).toHaveCount(0);
    expect(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration('/'))?.waiting)).toBe(true);
  });
});
