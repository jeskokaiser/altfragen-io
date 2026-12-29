import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // Needs the test project and a password: playwright.testproject.config.ts.
  testIgnore: 'testproject/**',
  forbidOnly: !!process.env.CI,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:4173',
    locale: 'de-DE',
    // The app's service worker would answer page loads past `page.route`.
    serviceWorkers: 'block',
    // And should anything else slip past it: a dead proxy, so it fails instead of going live.
    proxy: { server: 'http://localhost:9', bypass: 'localhost' },
  },
  webServer: {
    // Builds itself, so a run never tests a stale dist.
    command: 'npm run build && npm run preview -- --host localhost --port 4173 --strictPort',
    url: 'http://localhost:4173',
  },
});
