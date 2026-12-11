// Phone layouts of the pages that need no Supabase project (the marketplace pages are in marketplace.spec.ts, "phone layouts").
// For each page, at 320 and 390 px, in EN and ES: no sideways scroll and no serious or critical axe issue.
import { test, expect } from '@playwright/test';
import { LOCALES, axeSeriousOrCritical, open } from './helpers';

const PAGES = ['/', '/pros/', '/services/', '/book/', '/how-it-works/', '/resources/', '/guide/', '/console/', '/offline/'];

test.describe('phone layouts', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone projects only (iPhone and Pixel)');
  for (const locale of LOCALES) {
    for (const width of [320, 390]) {
      for (const p of PAGES) {
        test(`${p} at ${width}px [${locale}]: no sideways scroll, axe clean`, async ({ page }) => {
          await page.setViewportSize({ width, height: 700 });
          // /offline/ is static, has no script and shows both languages itself (no locale switch to wait for).
          if (p === '/offline/') await page.goto(p); else await open(page, p, locale);
          await page.waitForLoadState('networkidle');
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(over, `${p} overflows by ${over}px`).toBeLessThanOrEqual(0);
          const v = await axeSeriousOrCritical(page);
          expect(v.map((x) => `${x.id}: ${x.help}`), `axe on ${p}`).toEqual([]);
        });
      }
    }
  }
});
