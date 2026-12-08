# Playwright: network mocking, offline, service workers, accessibility testing

Sources:
- https://playwright.dev/docs/mock
- https://playwright.dev/docs/network
- https://playwright.dev/docs/service-workers
- https://playwright.dev/docs/accessibility-testing
- https://playwright.dev/docs/aria-snapshots
- https://playwright.dev/docs/api/class-browsercontext#browser-context-set-offline

- **Mock APIs** so CI never calls real Claude, GitHub, Stripe or Supabase: `await page.route('**/api/bookings', (route) => route.fulfill({ json: [...] }))`; `route.abort()` to simulate failures; `route.continue()` to pass through. `page.routeFromHAR()` replays recorded traffic.
- Note: requests handled by a service worker aren't seen by `page.route`; set `serviceWorkers: 'block'` in tests that mock the network, or route at the context level.
- **Offline:** `await context.setOffline(true)` (or `use: { offline: true }`). Test the PWA: register SW, wait for `navigator.serviceWorker.ready`, reload, go offline, assert the cached shell.
- **Accessibility:** use `@axe-core/playwright`: `const results = await new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze(); expect(results.violations).toEqual([])`. Automated checks find only some issues; also do keyboard and screen-reader passes.
- **ARIA snapshots**: `await expect(page.getByRole('navigation')).toMatchAriaSnapshot(...)` to lock the accessibility tree of key components.
