import { defineConfig } from 'vitest/config';

import { HANG_BOUND_MS } from '../../vitest.hang-bound';

/** The loopback qualification runs the real pinned executable; it is never part of `test`. */
export default defineConfig({
  test: {
    include: ['src/qualification/**/*.qualify.ts'],
    environment: 'node',
    testTimeout: HANG_BOUND_MS,
    hookTimeout: HANG_BOUND_MS,
    fileParallelism: false,
  },
});
