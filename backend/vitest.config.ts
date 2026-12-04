import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false, // integration suites share one test chain and database
    reporters: ['default', 'json'],
    outputFile: { json: process.env.VITEST_JSON ?? '../evidence/tests/backend-vitest.json' },
  },
});
