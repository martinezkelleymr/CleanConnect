import { defineConfig, devices } from '@playwright/test';

// WebKit is not installed here, so the iPhone project runs Chromium with the iPhone descriptor
// (viewport, touch, DPR). It tests mobile layout, not Safari's engine. Never run `playwright install`.
// The test build has Supabase NOT configured: the four browser values are blanked for the build.
const PORT = 4173;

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
    { name: 'iPhone', use: { ...devices['iPhone 15'], browserName: 'chromium' } },
    { name: 'Pixel', use: { ...devices['Pixel 7'] } },
    { name: 'Desktop', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      SUPABASE_URL: '',
      SUPABASE_PUBLISHABLE_KEY: '',
      STRIPE_PUBLISHABLE_KEY: '',
      VAPID_PUBLIC_KEY: '',
    },
  },
});
