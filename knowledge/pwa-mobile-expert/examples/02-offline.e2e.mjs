// Runs the site in Chromium with Playwright, waits for the service worker,
// goes offline and checks the cached shell, the offline fallback and that /api is not cached.
// Sources: https://playwright.dev/docs/service-workers , https://playwright.dev/docs/api/class-browsercontext#browser-context-set-offline
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // app repo: import from @playwright/test

const root = new URL('./site/', import.meta.url);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json' };
let apiHits = 0;
const server = http.createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  if (path.startsWith('/api/')) { apiHits++; res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  try {
    const file = path === '/' ? 'index.html' : path.slice(1);
    const body = await readFile(new URL(file, root));
    res.writeHead(200, { 'content-type': types[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream',
                         ...(file === 'sw.js' ? { 'cache-control': 'no-cache' } : {}) });
    res.end(body);
  } catch { res.writeHead(404).end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://localhost:${server.address().port}`;   // localhost counts as a secure context

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base + '/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();                                       // now controlled by the worker
  assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'page is controlled');
  await page.evaluate(() => fetch('/api/bookings'));

  await context.setOffline(true);
  await page.reload();
  assert.equal(await page.textContent('h1'), 'Book a cleaning', 'app shell served from cache offline');
  await page.goto(base + '/bookings/123');
  assert.equal(await page.textContent('h1'), "You're offline", 'uncached navigation falls back to offline.html');
  const apiOffline = await page.evaluate(() => fetch('/api/bookings').then(() => 'served', () => 'network error'));
  assert.equal(apiOffline, 'network error', '/api is never served from cache');
  assert.equal(apiHits, 1);
  console.log('PASS: service worker offline behaviour verified in Chromium');
} finally {
  await browser.close();
  server.close();
}
