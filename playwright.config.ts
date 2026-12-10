import { defineConfig, devices } from '@playwright/test';

// WebKit is not installed here, so the iPhone project runs Chromium with the iPhone descriptor
// (viewport, touch, DPR). It tests mobile layout, not Safari's engine. Never run `playwright install`.
// The test build has Supabase NOT configured: the four browser values are blanked for the build.
const PORT = 4173;
// The marketplace pages need a build with Supabase configured (the fixtures mock the project at this origin).
// Second build into .netlify/ (not shipped, not scanned as a page), second preview server.
const SB_PORT = 4174;
const MARKETPLACE = '**/marketplace.spec.ts';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: 'line',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off',
    serviceWorkers: 'block',
    timezoneId: 'America/New_York',
  },
  projects: [
    { name: 'iPhone', testIgnore: MARKETPLACE, use: { ...devices['iPhone 15'], browserName: 'chromium' } },
    { name: 'Pixel', testIgnore: MARKETPLACE, use: { ...devices['Pixel 7'] } },
    { name: 'Desktop', testIgnore: MARKETPLACE, use: { ...devices['Desktop Chrome'] } },
    { name: 'iPhone-marketplace', testMatch: MARKETPLACE, use: { ...devices['iPhone 15'], browserName: 'chromium', baseURL: `http://localhost:${SB_PORT}` } },
    { name: 'Desktop-marketplace', testMatch: MARKETPLACE, use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${SB_PORT}` } },
  ],
  webServer: [{
    command: `npm run build && npx vite preview --port ${PORT} --strictPort --bypass-lock`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      SUPABASE_URL: '',
      SUPABASE_PUBLISHABLE_KEY: '',
      STRIPE_PUBLISHABLE_KEY: '',
      VAPID_PUBLIC_KEY: '',
    },
  }, {
    command: `npx vite build --outDir .netlify/sb-dist --emptyOutDir && npx vite preview --outDir .netlify/sb-dist --port ${SB_PORT} --strictPort --bypass-lock`,
    url: `http://localhost:${SB_PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      SUPABASE_URL: 'https://cctestref.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_' + 'cctestfixture00000000000000',
      STRIPE_PUBLISHABLE_KEY: '',
      VAPID_PUBLIC_KEY: '',
    },
  }],
});
