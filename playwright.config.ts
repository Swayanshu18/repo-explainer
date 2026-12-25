import { defineConfig } from '@playwright/test';

// A port of its own, so the tests never read a dev server already running on 5180.
const PORT = 5190;
const ORIGIN = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.e2e.ts',
  outputDir: './test-results',
  timeout: 30_000,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  use: { baseURL: ORIGIN, browserName: 'chromium', trace: 'retain-on-failure' },
  webServer: { command: `npx vite --port ${PORT} --strictPort --bypass-lock`, url: ORIGIN, reuseExistingServer: false },
});
