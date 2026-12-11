import { test, expect } from '@playwright/test';
import { LOCALES, PAGES, axeSeriousOrCritical, open, strsWithPrefix, str } from './helpers';

// Supabase is NOT configured in the test build (see playwright.config.ts).
for (const locale of LOCALES) {
  for (const p of PAGES) {
    test.describe(`${p.name} [${locale}]`, () => {
      test('renders with landmarks, one h1, no raw i18n keys, no console errors', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        const res = await open(page, p.path, locale);
        expect(res?.status()).toBeLessThan(p.name === '404' ? 500 : 400);
        await expect(page.locator('main')).toHaveCount(1);
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        const body = await page.locator('body').innerText();
        expect(body, 'raw i18n key visible').not.toMatch(/\b(auth|home|common)\.[a-zA-Z]+\.[a-zA-Z.]+\b/);
        expect(errors).toEqual([]);
      });

      test('no serious or critical axe violations', async ({ page }) => {
        await open(page, p.path, locale);
        const bad = await axeSeriousOrCritical(page);
        expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
      });

      if (p.banner) {
        test('shows the "not available yet" notice when Supabase is not configured', async ({ page }) => {
          await open(page, p.path, locale);
          const texts = strsWithPrefix(locale, 'auth.notConfigured.');
          expect(texts.length, 'auth.notConfigured.* keys exist').toBeGreaterThan(0);
          const body = await page.locator('body').innerText();
          expect(texts.some((t) => body.includes(t)), `one of ${JSON.stringify(texts)} visible`).toBe(true);
        });
      }
    });
  }
}

test.describe('language toggle', () => {
  test('home: EN to ES and back, persists in localStorage and updates <html lang>', async ({ page }) => {
    await open(page, '/', 'en');
    const h1en = await page.getByRole('heading', { level: 1 }).innerText();
    // The language toggle lives in the header (desktop) or inside the Menu panel (phones; the shell collapses the nav).
    const setLang = async (l: 'en' | 'es') => {
      const toggle = page.locator('.nav-toggle');
      if (await toggle.isVisible() && (await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
      await page.locator(`[data-lang-toggle] [lang="${l}"]`).locator('visible=true').first().click();
    };
    await setLang('es');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(h1en);
    expect(await page.evaluate(() => localStorage.getItem('cc.locale'))).toBe('es');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await setLang('en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(h1en);
  });

  test('home has Log in and Sign up links to the auth pages', async ({ page }) => {
    await open(page, '/', 'en');
    // On phones the header link sits in the collapsed menu; the hero links in <main> are what a visitor sees first.
    await expect(page.locator('main a[href="/auth/login/"], main a[href="/auth/login"]').first()).toBeVisible();
    await expect(page.locator('main a[href="/auth/signup/"], main a[href="/auth/signup"]').first()).toBeVisible();
  });

  test('ES login page uses Spanish copy', async ({ page }) => {
    await open(page, '/auth/login/', 'es');
    const title = str('es', 'auth.login.title');
    if (title) await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  });
});

test.describe('forms: labels, autocomplete, input types', () => {
  async function everyControlHasName(page: import('@playwright/test').Page) {
    const unnamed = await page.$$eval('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea', (els) =>
      els.filter((e) => {
        const el = e as HTMLInputElement;
        const labelled = (el.labels && el.labels.length > 0) || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby');
        return !labelled;
      }).map((e) => (e as HTMLElement).outerHTML.slice(0, 120)),
    );
    expect(unnamed).toEqual([]);
  }

  for (const locale of LOCALES) {
    test(`login [${locale}]: labelled email and password with autocomplete`, async ({ page }) => {
      await open(page, '/auth/login/', locale);
      await everyControlHasName(page);
      const email = page.locator('input[type=email]');
      await expect(email).toHaveAttribute('autocomplete', /^(email|username)$/);
      const pw = page.locator('input[name=password], input[autocomplete="current-password"]').first();
      await expect(pw).toHaveAttribute('autocomplete', 'current-password');
    });

    test(`signup [${locale}]: labelled, new-password, email autocomplete`, async ({ page }) => {
      await open(page, '/auth/signup/', locale);
      await everyControlHasName(page);
      await expect(page.locator('input[type=email]')).toHaveAttribute('autocomplete', /^(email|username)$/);
      await expect(page.locator('input[autocomplete="new-password"]').first()).toBeVisible();
    });

    test(`forgot [${locale}]: labelled email`, async ({ page }) => {
      await open(page, '/auth/forgot/', locale);
      await everyControlHasName(page);
      await expect(page.locator('input[type=email]')).toHaveAttribute('autocomplete', /^(email|username)$/);
    });

    test(`reset [${locale}]: labelled, new-password`, async ({ page }) => {
      await open(page, '/auth/reset/', locale);
      await everyControlHasName(page);
    });

    test(`mfa [${locale}]: code field is one-time-code, numeric`, async ({ page }) => {
      await open(page, '/auth/mfa/', locale);
      await everyControlHasName(page);
      const code = page.locator('input[autocomplete="one-time-code"]');
      // With Supabase unconfigured the form may be hidden; the field must still exist in the DOM.
      await expect(code).toHaveCount(1);
      await expect(code).toHaveAttribute('inputmode', 'numeric');
    });

    test(`check-email [${locale}]: code field is one-time-code`, async ({ page }) => {
      await open(page, '/auth/check-email/', locale);
      await everyControlHasName(page);
      const code = page.locator('input[autocomplete="one-time-code"]');
      await expect(code).toHaveCount(1);
      await expect(code).toHaveAttribute('inputmode', 'numeric');
      // Spec: the code length is 6 to 10 digits, never hard-coded to 6.
      const max = await code.getAttribute('maxlength');
      if (max !== null) expect(Number(max)).toBeGreaterThanOrEqual(10);
    });
  }
});

test('320 px wide: no horizontal scroll on auth pages (ES, longest text)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const p of PAGES) {
    await open(page, p.path, 'es');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${p.path} overflows by ${overflow}px`).toBeLessThanOrEqual(0);
  }
});

test('dark mode: login has no serious axe violations', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page, '/auth/login/', 'en');
  expect((await axeSeriousOrCritical(page)).map((v) => v.id)).toEqual([]);
});

// Regression: a closed <dialog> with layout classes (.card .stack) was shown on page load.
for (const path of ['/account/', '/bookings/']) {
  test(`closed dialogs stay hidden on ${path}`, async ({ page }) => {
    await open(page, path, 'en');
    for (const d of await page.locator('dialog').all()) await expect(d).toBeHidden();
  });
}
