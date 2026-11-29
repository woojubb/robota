import { defineConfig } from 'vitest/config';

/** The loopback qualification runs the real pinned executable; it is never part of `test`. */
export default defineConfig({
  test: {
    include: ['src/qualification/**/*.qualify.ts'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
