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
      // Keep uploads/sessions out of the repo during tests.
      UPLOAD_DIR: join(tmpdir(), 'derrick-motors-test', 'uploads'),
      DATA_DIR: join(tmpdir(), 'derrick-motors-test', 'data'),
    },
    fileParallelism: false,
    include: ['src/tests/**/*.test.ts'],
  },
});
