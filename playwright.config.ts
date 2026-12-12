import { defineConfig } from '@playwright/test';
import path from 'node:path';

const PORT = Number(process.env.E2E_PORT || 4174);
const baseURL = `http://127.0.0.1:${PORT}`;
const dbPath = path.resolve(process.cwd(), 'data', 'e2e-test.sqlite');

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'test-results/html-report' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],
  outputDir: 'test-results/artifacts',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    launchOptions: {
      args: ['--use-fake-device-for-media-stream'],
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  webServer: {
    command: 'npx tsx src/index.ts',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: String(PORT),
      DB_ENGINE: 'sqlite',
      SUPABASE_DB_URL: '',
      DATABASE_URL: '',
      DB_PATH: dbPath,
      NODE_ENV: 'development',
      ADMIN_PASSWORD: '11223344',
      SESSION_SECRET: 'e2e-playwright-secret',
      LOGIN_MAX_ATTEMPTS: '1000',
      WA_PHONE_NUMBER_ID: '',
      WA_ACCESS_TOKEN: '',
      WA_VERIFY_TOKEN: '',
      WA_APP_SECRET: '',
      OPENAI_API_KEY: '',
      AI_MODEL: 'gpt-4o',
      CHARGING_ENABLED: 'false',
      DISCOVERY_ENABLED: 'false',
    },
  },
  globalSetup: './tests/e2e/global-setup.ts',
});
