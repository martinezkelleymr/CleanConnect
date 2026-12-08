// Example 1: CleanConnect Playwright config: iPhone, Pixel and desktop projects with a static web server.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  reporter: 'line',
  use: { baseURL: 'http://localhost:4173', trace: 'off', serviceWorkers: 'block' },
  projects: [
    // WebKit isn't installed in this container, so the iPhone project runs Chromium with the iPhone
    // descriptor (layout, touch, DPR). In CI with WebKit installed, drop browserName to test Safari's engine.
    { name: 'iPhone', use: { ...devices['iPhone 15'], browserName: 'chromium' } },
    { name: 'Pixel', use: { ...devices['Pixel 7'] } },
    { name: 'Desktop', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: { command: 'node serve.mjs', url: 'http://localhost:4173/bookings.html', reuseExistingServer: !process.env.CI },
});
