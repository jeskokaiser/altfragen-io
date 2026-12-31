import { defineConfig, devices } from '@playwright/test';
import { LIVE_PROJECT, SUPABASE_KEY, SUPABASE_URL } from './e2e/testproject/project';

// Not in `dist`: this build must never be deployed.
const OUT_DIR = 'node_modules/.cache/testproject-build';

/**
 * The app and the access rules against a real database: the test project with
 * the rows of `supabase/seed.sql`, never the live project. How to run it is in
 * `supabase/README.md`.
 */
export default defineConfig({
  testDir: 'e2e/testproject',
  // The files run side by side, each cleans up only what it has added itself.
  workers: 2,
  // A test can have to wait until its account may write again, see `pace` in project.ts.
  timeout: 90_000,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:4174',
    locale: 'de-DE',
    serviceWorkers: 'block',
    proxy: process.env.HTTPS_PROXY
      ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' }
      : undefined,
  },
  webServer: {
    // The live project's address must be gone from the build, or nothing starts.
    command: [
      `npm run build -- --outDir ${OUT_DIR} --emptyOutDir`,
      `! grep -rqF ${LIVE_PROJECT} ${OUT_DIR}`,
      `npm run preview -- --outDir ${OUT_DIR} --host localhost --port 4174 --strictPort`,
    ].join(' && '),
    env: {
      VITE_TESTPROJECT_URL: SUPABASE_URL,
      VITE_TESTPROJECT_PUBLISHABLE_KEY: SUPABASE_KEY,
      VITE_GLITCHTIP_DSN: '',
      SENTRY_AUTH_TOKEN: '',
    },
    url: 'http://localhost:4174',
  },
});
