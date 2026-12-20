import { defineConfig } from '@playwright/test';

// Local by default (wrangler dev on :8788 with a fresh state dir).
// Set BASE_URL=https://talky.<you>.workers.dev to run the same suite against production.
const BASE = process.env.BASE_URL;

export default defineConfig({
  testDir: 'tests',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: BASE || 'http://localhost:8788',
    browserName: 'chromium',
    launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
    trace: 'retain-on-failure',
  },
  webServer: BASE
    ? undefined
    : {
        command: 'rm -rf .wrangler/test-state && npx vite build && npx wrangler dev --port 8788 --ip 127.0.0.1 --persist-to .wrangler/test-state',
        url: 'http://localhost:8788/api/health',
        reuseExistingServer: false,
        timeout: 120_000,
      },
});
