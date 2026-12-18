import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 120000,
  expect: { timeout: 20000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5193',
    headless: true,
    // PW_CHANNEL=chrome runs the tests in the installed Google Chrome instead of Playwright's download.
    ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}),
    viewport: { width: 1440, height: 900 },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] },
  },
  webServer: {
    command: 'npm run dev',
    // Never a real key or the real task file in browser tests.
    env: { OFFICE_DATABASE: ':memory:', OFFICE_PORT: '4339', OFFICE_FRONTEND_PORT: '5193', OFFICE_RESULTS_DIR: ':memory:', ENABLE_MAUSBOT_LIVE_CONTROL: 'false' },
    url: 'http://127.0.0.1:5193',
    reuseExistingServer: false,
    timeout: 60000,
  },
});
