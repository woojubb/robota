import { defineConfig } from 'vitest/config';

import { HANG_BOUND_MS } from '../../vitest.hang-bound';

/**
 * Built-binary E2E project: suites that spawn the real product CLI binary
 * (`*.bintest.ts`). Excluded from the default test run (outside the default include); run via
 * `pnpm --filter @robota-sdk/agent-cli test:bin` after building @robota-sdk/agent-cli.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.bintest.ts'],
    environment: 'node',
    globals: true,
    testTimeout: HANG_BOUND_MS,
    hookTimeout: HANG_BOUND_MS,
    pool: 'forks',
    fileParallelism: false,
  },
});
