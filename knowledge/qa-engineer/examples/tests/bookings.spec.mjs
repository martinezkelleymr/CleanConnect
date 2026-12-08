// Example 2: E2E tests with mocked API, Spanish locale, failure state and axe, on all three projects.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const BOOKINGS = [{ id: 'b1', service: 'Standard clean', price_cents: 17500 }, { id: 'b2', service: 'Deep clean', price_cents: 29000 }];

test('lists bookings with USD prices from the mocked API', async ({ page }) => {
  await page.route('**/api/bookings', (route) => route.fulfill({ json: BOOKINGS }));
  await page.goto('/bookings.html');
  const items = page.getByRole('list', { name: 'Upcoming bookings' }).getByRole('listitem');
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText('$175.00');
  await expect(page.getByRole('button', { name: 'Cancel Deep clean' })).toBeVisible();
});

test.describe('Spanish', () => {
  test.use({ locale: 'es-US' });
  test('shows the empty state in Spanish', async ({ page }) => {
    await page.route('**/api/bookings', (route) => route.fulfill({ json: [] }));
    await page.goto('/bookings.html');
    await expect(page.getByRole('status')).toHaveText('Aún no tienes reservas.');
  });
});

test('shows a helpful error when the API fails', async ({ page }) => {
  await page.route('**/api/bookings', (route) => route.fulfill({ status: 500, body: 'boom' }));
  await page.goto('/bookings.html');
  await expect(page.getByRole('status')).toHaveText("We couldn't load your bookings. Try again.");
});

test('has no axe violations (WCAG 2.2 AA)', async ({ page }) => {
  await page.route('**/api/bookings', (route) => route.fulfill({ json: BOOKINGS }));
  await page.goto('/bookings.html');
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await page.addScriptTag({ content: axeSource });   // app repo: @axe-core/playwright AxeBuilder
  const { violations } = await page.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }));
  expect(violations.map((v) => v.id)).toEqual([]);
});
