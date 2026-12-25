import { defineConfig } from 'vitest/config';

// An example installs and runs on its own, so it states the bound instead of importing the
// repository's: the time after which a test or hook is taken to hang, not a speed allowance.
const HANG_BOUND_MS = 120_000;

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    testTimeout: HANG_BOUND_MS,
    hookTimeout: HANG_BOUND_MS,
  },
});
