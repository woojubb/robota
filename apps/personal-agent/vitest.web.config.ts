import { defineConfig, mergeConfig } from 'vitest/config';
import { resourceCeiling } from '../../vitest.shared';
export default mergeConfig(
  resourceCeiling,
  defineConfig({
    test: {
      include: ['web/**/*.test.{ts,tsx}'],
      environment: 'node',
      setupFiles: ['./web/testing/setup.ts'],
    },
  }),
);
