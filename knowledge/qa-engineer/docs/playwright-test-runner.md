# Playwright Test: config, projects, devices, locators, assertions

Sources:
- https://playwright.dev/docs/test-configuration
- https://playwright.dev/docs/test-projects
- https://playwright.dev/docs/emulation
- https://playwright.dev/docs/locators
- https://playwright.dev/docs/test-assertions
- https://playwright.dev/docs/test-webserver
- https://playwright.dev/docs/best-practices

- Install `@playwright/test`; config in `playwright.config.ts` with `defineConfig({ testDir, use: { baseURL, trace }, projects, webServer })`. Run `npx playwright test`; CI: `--trace off` unless debugging, `--reporter=line`.
- **Projects** run the same tests on several configurations: `{ name: 'iPhone', use: { ...devices['iPhone 15'] } }`, `{ name: 'Pixel', use: { ...devices['Pixel 7'] } }`, `{ name: 'Desktop', use: { ...devices['Desktop Chrome'] } }`. A device descriptor sets `viewport`, `userAgent`, `deviceScaleFactor`, `isMobile`, `hasTouch` and `defaultBrowserType` (iPhone → WebKit). Override `browserName` if a browser isn't installed (note that this tests mobile layout, not Safari's engine).
- Other emulation: `locale: 'es-US'`, `timezoneId: 'America/New_York'`, `colorScheme: 'dark'`, `reducedMotion: 'reduce'`, `geolocation` + `permissions`, `offline: true`.
- **webServer** starts the app before tests: `{ command: 'npx serve dist -l 4173', url: 'http://localhost:4173', reuseExistingServer: !process.env.CI }`.
- **Locators** (best practice: user-facing): `getByRole('button', { name: 'Book cleaning' })`, `getByLabel`, `getByText`, `getByPlaceholder`, `getByTestId` as a last resort. Locators are strict: an action on a locator that matches more than one element throws.
- **Web-first assertions** auto-wait and retry until timeout (default 5 s): `await expect(locator).toBeVisible()`, `toHaveText`, `toHaveValue`, `toHaveAttribute`, `toHaveURL`, `toHaveCount`, `toBeFocused`. Don't use manual `waitForTimeout`.
- Tests are isolated: each gets a fresh `BrowserContext` (cookies/storage). Use `test.beforeEach`, fixtures, and `test.describe`. Run in parallel by default (`fullyParallel`, `workers`). Use `retries: 2` on CI only.
- Best practices: test user-visible behaviour, avoid testing third-party sites (mock them), keep tests independent, use `trace: 'on-first-retry'` for debugging.
