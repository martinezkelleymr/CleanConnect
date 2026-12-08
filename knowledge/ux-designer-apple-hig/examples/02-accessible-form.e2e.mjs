// Example 2: check the form with axe-core (WCAG 2.2 A/AA rules) in Chromium and test the error flow.
// Sources: https://playwright.dev/docs/accessibility-testing , https://github.com/dequelabs/axe-core
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(new URL('./site/address-form.html', import.meta.url).href);
  await page.addScriptTag({ content: axeSource });
  const results = await page.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }));
  assert.deepEqual(results.violations.map((v) => v.id), [], 'no axe violations');

  await page.getByRole('button', { name: 'Choose a time' }).click();
  assert.equal(await page.getByLabel('ZIP code').getAttribute('aria-invalid'), 'true');
  assert.ok(await page.getByLabel('ZIP code').evaluate((el) => el === document.activeElement), 'focus moves to the field in error');
  assert.ok(await page.getByText('Enter a 5-digit ZIP code.').isVisible());

  await page.getByLabel('ZIP code').fill('33139');
  await page.getByRole('button', { name: 'Choose a time' }).click();
  assert.equal(await page.getByRole('status').textContent(), 'Saved. Choose a time next.');
  console.log(`PASS: 0 axe violations (${results.passes.length} rules passed); error flow accessible`);
} finally { await browser.close(); }
