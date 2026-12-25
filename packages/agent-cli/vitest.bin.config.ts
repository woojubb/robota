import { defineConfig, mergeConfig } from 'vitest/config';

import { fromProductSource } from '../../vitest.shared';

/**
 * Built-binary E2E project: suites that spawn the real product CLI binary
 * (`*.bintest.ts`). Excluded from the default test run (outside the default include); run via
 * `pnpm --filter @robota-sdk/agent-cli test:bin` after building @robota-sdk/agent-cli.
 */
export default mergeConfig(
  fromProductSource,
  defineConfig({
    test: {
      include: ['src/**/*.bintest.ts'],
      environment: 'node',
      globals: true,
      fileParallelism: false,
    },
  }),
);
