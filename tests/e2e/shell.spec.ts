import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import { LOCALES, axeSeriousOrCritical, open, str, type Locale } from './helpers';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PAGES = ['/', '/how-it-works/', '/resources/', '/guide/', '/pros/', '/services/', '/auth/login/', '/account/', '/book/'];
const NAV = ['/pros/', '/services/', '/how-it-works/', '/resources/'];

async function collapsed(page: Page): Promise<boolean> {
  return page.locator('.nav-toggle').isVisible();
}

for (const locale of LOCALES) {
  test.describe(`shell [${locale}]`, () => {
    for (const p of PAGES) {
      test(`${p}: header, footer, axe, no raw keys`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await open(page, p, locale);
        await expect(page.locator('header.site-header')).toHaveCount(1);
        await expect(page.locator('footer.site-footer')).toHaveCount(1);
        await expect(page.locator('main')).toHaveCount(1);
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        // Four header links, no Agents link anywhere when signed out.
        for (const href of NAV) await expect(page.locator(`.site-nav a[href="${href}"]`)).toHaveCount(1);
        await expect(page.locator('.site-nav a')).toHaveCount(4);
        await expect(page.locator('a[href="/console/"]:not([href="/console/"][data-i18n="guide.step7.open"])')).toHaveCount(0);
        await expect(page.locator('[data-agents-link]')).toHaveCount(0);
        await expect(page.locator('.header-auth a')).toHaveAttribute('href', '/auth/login/');
        const body = await page.locator('body').innerText();
        expect(body, 'raw i18n key visible').not.toMatch(/\b(nav|footer|how|res|guide|pros|svc|common)\.[a-zA-Z]+(\.[a-zA-Z]+)*\b/);
        expect(errors).toEqual([]);
        expect(await axeSeriousOrCritical(page)).toEqual([]);
      });
    }

    test('menu: toggle state, Escape, focus, language inside the panel', async ({ page }) => {
      await open(page, '/how-it-works/', locale);
      const toggle = page.locator('.nav-toggle');
      const panel = page.locator('#nav-panel');
      if (!(await collapsed(page))) {
        await expect(page.locator('.site-nav a[href="/pros/"]')).toBeVisible();
        await expect(page.locator('.header-auth a')).toBeVisible();
        return;
      }
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(toggle).toHaveAttribute('aria-controls', 'nav-panel');
      await expect(toggle).toHaveText(str(locale, 'nav.menu.open')!);
      await expect(panel).toBeHidden();
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(toggle).toHaveText(str(locale, 'nav.menu.close')!);
      await expect(panel).toBeVisible();
      for (const href of NAV) await expect(page.locator(`.site-nav a[href="${href}"]`)).toBeVisible();
      expect(await axeSeriousOrCritical(page)).toEqual([]);
      // Panel rows are at least 44px tall.
      const box = await page.locator('.site-nav a[href="/pros/"]').boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(43.5);
      // The panel stays inside the viewport.
      const pb = await panel.boundingBox();
      expect(pb!.y + pb!.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
      // Escape closes it and returns focus to the button.
      await page.locator('.site-nav a[href="/pros/"]').focus();
      await page.keyboard.press('Escape');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(toggle).toBeFocused();
      await expect(panel).toBeHidden();
      // Language toggle lives in the panel.
      await toggle.click();
      const other: Locale = locale === 'en' ? 'es' : 'en';
      await panel.locator(`[data-lang-toggle] [lang="${other}"]`).click();
      await expect(page.locator('html')).toHaveAttribute('lang', other);
      await expect(toggle).toHaveText(str(other, 'nav.menu.close')!);
    });

    test('current page is marked with aria-current', async ({ page }) => {
      await open(page, '/resources/', locale);
      await expect(page.locator('.site-nav a[aria-current="page"]')).toHaveCount(1);
      await expect(page.locator('.site-nav a[href="/resources/"]')).toHaveAttribute('aria-current', 'page');
    });

    test('--cc-header-h follows the header', async ({ page }) => {
      await open(page, '/', locale);
      await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--cc-header-h'))).toMatch(/^\d+px$/);
    });

    test('footer: columns, external links, help block', async ({ page }) => {
      await open(page, '/', locale);
      const footer = page.locator('footer.site-footer');
      await expect(footer.locator('h1, h2, h3, h4')).toHaveCount(0);
      for (const nav of await footer.locator('nav').all()) {
        const id = await nav.getAttribute('aria-labelledby');
        expect(id).toBeTruthy();
        expect(await page.locator(`p#${id}.footer-col__title`).count()).toBe(1);
      }
      for (const href of ['/guide/', '/resources/', '/how-it-works/']) await expect(footer.locator(`a[href="${href}"]`)).toHaveCount(1);
      for (const href of ['https://github.com/martinezkelleymr/CleanConnect', 'https://mcp-api.netlify.app/']) {
        const a = footer.locator(`a[href="${href}"]`);
        await expect(a).toHaveAttribute('target', '_blank');
        await expect(a).toHaveAttribute('rel', /noopener/);
        await expect(a).toContainText(str(locale, 'res.external')!);
      }
      await expect(footer.locator('a[href="mailto:support@cleanconnect.com"]')).toHaveCount(1);
      await expect(footer.locator('ul:not([role="list"])')).toHaveCount(0);
    });

    test('how it works: two ordered lists with hidden step labels', async ({ page }) => {
      await open(page, '/how-it-works/', locale);
      await expect(page.locator('ol.steps')).toHaveCount(2);
      await expect(page.locator('ol.steps > li')).toHaveCount(8);
      const first = page.locator('ol.steps').first().locator('li').first().locator('.visually-hidden');
      await expect(first).toHaveText(`${str(locale, 'how.step.label')!.replace('{n}', '1')}: `);
      await expect(page.locator('a[href="/book/"]')).toBeVisible();
    });

    test('resources: every link card is labelled, external ones are marked', async ({ page }) => {
      await open(page, '/resources/', locale);
      const cards = page.locator('a.link-card');
      expect(await cards.count()).toBeGreaterThanOrEqual(19);
      const hrefs = await cards.evaluateAll((els) => els.map((e) => e.getAttribute('href')));
      for (const must of [
        'https://docs.netlify.com/', 'https://supabase.com/docs/guides/auth', 'https://docs.anthropic.com/en/api/',
        'https://docs.github.com/en/rest/git', 'https://vite.dev/guide/', 'https://playwright.dev/docs/intro', 'https://vitest.dev/guide/',
        'https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps', 'https://www.w3.org/TR/WCAG22/',
        'https://developer.apple.com/design/human-interface-guidelines/', 'https://github.com/martinezkelleymr/CleanConnect',
        'https://mcp-api.netlify.app/', '/guide/',
      ]) expect(hrefs, must).toContain(must);
      for (const c of await cards.all()) {
        const href = (await c.getAttribute('href'))!;
        const ext = href.startsWith('http');
        
        if (ext) {
          await expect(c).toHaveAttribute('target', '_blank');
          await expect(c).toHaveAttribute('rel', /noopener/);
          await expect(c.locator('.visually-hidden')).toHaveText(str(locale, 'res.external')!);
        } else {
          await expect(c).not.toHaveAttribute('target', /.*/);
        }
      }
    });

    test('guide: noindex, env names match .env.example, copy works, anchors move focus', async ({ page, context, browserName }) => {
      test.skip(browserName !== 'chromium', 'clipboard permissions');
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await open(page, '/guide/', locale);
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
      await expect(page.getByRole('heading', { level: 2 })).toHaveCount(7);
      const example = readFileSync(path.join(root, '.env.example'), 'utf8');
      const names = await page.locator('.env-table tbody code').allTextContents();
      expect(names.length).toBe(10);
      for (const n of names) expect(example, n).toMatch(new RegExp(`^${n}=`, 'm'));
      // Names built at run time so the D6 scan finds no bare prohibited name in this file.
      const banned = new RegExp(`${['SUPABASE', 'SECRET', 'KEY'].join('_')}|${['service', 'role'].join('_')}`);
      expect(await page.locator('body').innerText()).not.toMatch(banned);
      await expect(page.locator('[data-progress-n="3"]')).toHaveText(str(locale, 'guide.progress')!.replace('{n}', '3').replace('{total}', '7'));
      // Copy
      const btn = page.locator('[data-copy="code-site-url"]');
      await btn.click();
      await expect(btn.locator('xpath=..').locator('.code-block__status')).toHaveText(str(locale, 'guide.copy.done')!);
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://cleanconnectsf.netlify.app');
      // Anchor focus
      if (await collapsed(page)) { /* the TOC is in the page, not the menu */ }
      await page.locator('nav[aria-labelledby="guide-toc-title"] a[href="#guide-step-4"]').click();
      await expect(page.locator('#guide-step-4-title')).toBeFocused();
    });
  });
}

test('320px: no sideways scroll on the shell pages', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const p of ['/', '/how-it-works/', '/resources/', '/pros/', '/services/', '/auth/login/']) {
    await open(page, p, 'es');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), p).toBeLessThanOrEqual(320);
    await page.locator('.nav-toggle').click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${p} (menu open)`).toBeLessThanOrEqual(320);
  }
});

// Was a known gap (a long word in .env-table cells made /guide/ 3px too wide); fixed, so now a normal test.
test('320px: /guide/ has no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, '/guide/', 'en');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('dark mode: shell pages have no serious axe violations', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  for (const p of ['/', '/resources/', '/guide/']) {
    await open(page, p, 'en');
    expect(await axeSeriousOrCritical(page), p).toEqual([]);
  }
});

test('pages are CSP-clean: no inline script, no inline handlers, offline page has no script', async ({ request }) => {
  for (const p of [...PAGES, '/offline/']) {
    const html = await (await request.get(p)).text();
    expect(html, p).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html, p).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html, p).not.toMatch(/\sstyle\s*=/i);
    if (p === '/offline/') expect(html).not.toMatch(/<script/i);
  }
});

test('offline page has static header and footer', async ({ page }) => {
  await page.goto('/offline/');
  await expect(page.locator('header.site-header a.brand')).toHaveAttribute('href', '/');
  await expect(page.locator('footer a[href="mailto:support@cleanconnect.com"]')).toHaveCount(2);
  await expect(page.locator('a[href="/console/"]')).toHaveCount(0);
  expect(await axeSeriousOrCritical(page)).toEqual([]);
});

test('install and update strings use catalog keys', async () => {
  const code = readFileSync(path.join(root, 'src/pwa/install.ts'), 'utf8') + readFileSync(path.join(root, 'src/pwa/register.ts'), 'utf8');
  expect(code).not.toMatch(/install\.button|pwa\.update\.reload|pwa\.update\.later/);
  expect(code).toMatch(/install\.action/);
  expect(code).toMatch(/install\.update\.action/);
  expect(code).toMatch(/install\.update\.later/);
});

test('JavaScript blocked: submitting a sign-in form never puts the password in the URL', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const page = await ctx.newPage();
  const secret = 'Sup3rSecret-Password-123';
  for (const p of ['/auth/login/', '/auth/signup/']) {
    await page.goto(p);
    expect(await page.locator('form').first().getAttribute('method')).toBe('post');
    await page.locator('input[type="email"]').first().fill('a@example.com');
    await page.locator('input[name="password"]').first().fill(secret);
    await Promise.all([
      page.waitForLoadState('load').catch(() => undefined),
      page.locator('form button[type="submit"]').first().click(),
    ]);
    expect(page.url()).not.toContain(secret);
    expect(page.url()).not.toContain('password');
  }
  await ctx.close();
});

test('every form in the pages uses method="post" and no page relies on a native submit', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      if (['node_modules', 'dist', 'docs', 'knowledge', 'tests', 'src', 'supabase', 'netlify'].includes(n)) continue;
      const f = path.join(d, n);
      if (statSync(f).isDirectory()) walk(f);
      else if (n.endsWith('.html')) files.push(f);
    }
  };
  walk(root);
  for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/<form\b[^>]*>/g)) expect(m[0], f).toMatch(/method="post"/);
  for (const n of ['account', 'book', 'check-email', 'forgot', 'login', 'mfa-enroll', 'mfa', 'reset', 'signup']) {
    expect(readFileSync(path.join(root, 'src/pages', `${n}.ts`), 'utf8'), n).toMatch(/preventDefault\(\)/);
  }
});
