import { defineConfig } from 'vitest/config';

import { HANG_BOUND_MS } from '../../vitest.hang-bound';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    testTimeout: HANG_BOUND_MS,
    hookTimeout: HANG_BOUND_MS,
  },
});
