import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:1420', viewport: { width: 1280, height: 860 }, screenshot: 'only-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 860 } } },
    // The desktop app runs in WebKitGTK on Linux; Playwright's WebKit is the closest match. Tests that touch files,
    // streams or other browser APIs run here too (see CLAUDE.md).
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 860 } }, testMatch: /(importCollection|fileImport|topbar|keepPages)\.spec\.ts/ },
  ],
  webServer: { command: 'pnpm dev', url: 'http://127.0.0.1:1420', reuseExistingServer: true, timeout: 60_000 },
});
