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
    },
    fileParallelism: false,
    include: ['src/tests/**/*.test.ts'],
  },
});
