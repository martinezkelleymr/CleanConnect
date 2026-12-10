import { test, expect } from '@playwright/test';
import { open } from './helpers';

// /auth/callback must never follow ?next= from the URL (open-redirect guard, spec 4.3 and docs/06 section 4).
// `next` lives only in sessionStorage, validated by takeNext(). With Supabase unconfigured there is no
// exchange, but the page must still not navigate anywhere because of the query string.
const EVIL = [
  'https://evil.example/',
  '//evil.example',
  '/\\evil.example',
  'javascript:alert(1)',
  '/account/',
];

for (const next of EVIL) {
  test(`ignores ?next=${next}`, async ({ page }) => {
    const nav: string[] = [];
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) nav.push(new URL(f.url()).pathname); });
    const requested: string[] = [];
    page.on('request', (r) => requested.push(r.url()));
    await open(page, `/auth/callback/?next=${encodeURIComponent(next)}&code=abc`, 'en');
    await page.waitForTimeout(1500); // allow any (wrong) redirect to fire; this is a negative test
    expect(new URL(page.url()).hostname).toBe('localhost');
    expect(new URL(page.url()).pathname).toMatch(/^\/auth\/callback\/?$/);
    // Our own page URL carries the test value in its query string; only a request TO that host is a failure.
    expect(requested.some((u) => { try { return new URL(u).hostname.endsWith('evil.example'); } catch { return false; } })).toBe(false);
  });
}

test('callback removes code and error from the address bar', async ({ page }) => {
  await open(page, '/auth/callback/?code=abc&error=access_denied&error_code=otp_expired', 'en');
  await expect.poll(() => new URL(page.url()).search, { timeout: 5000 }).not.toMatch(/code=|error/);
});

test('a stored next is same-origin only: an off-site value in sessionStorage is not followed', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('cc.next', 'https://evil.example/'));
  await open(page, '/auth/callback/', 'en');
  await page.waitForTimeout(1000);
  expect(new URL(page.url()).hostname).toBe('localhost');
});
