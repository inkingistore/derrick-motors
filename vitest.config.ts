import { tmpdir } from 'os';
import { join } from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: {
      DB_PATH: ':memory:',
      SKIP_MIGRATION: '1',
      NODE_ENV: 'test',
      ADMIN_PASSWORD: 'testpass',
      SESSION_SECRET: 'testsecret',
      // Email used by the unified login for the Managing Director owner.
      OWNER_EMAIL: 'owner@derrickmotors.test',
      // Keep uploads/sessions out of the repo during tests.
      UPLOAD_DIR: join(tmpdir(), 'derrick-motors-test', 'uploads'),
      DATA_DIR: join(tmpdir(), 'derrick-motors-test', 'data'),
      // Hard isolation from any real credentials in .env: `createDriver()` picks
      // Postgres whenever DATABASE_URL/SUPABASE_DB_URL is set, and `storageConfigured()`
      // does the same for SUPABASE_URL — so without these empty-string guards a
      // `dotenv` load would point `npm test` at the production database and buckets.
      // dotenv never overwrites variables that already exist, so setting them here
      // wins over .env, while empty strings mean "unset" to the app.
      DATABASE_URL: '',
      SUPABASE_DB_URL: '',
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      // Same guard for paid AI providers: a test must never spend a real key
      // from .env or reach the network. The chat route reports "unavailable".
      GEMINI_API_KEY: '',
      OPENAI_API_KEY: '',
    },
    fileParallelism: false,
    include: ['src/tests/**/*.test.ts'],
  },
});
