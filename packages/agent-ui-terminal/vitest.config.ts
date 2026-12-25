import { defineConfig, mergeConfig } from 'vitest/config';

import { fromSource } from '../../vitest.shared';

export default mergeConfig(
  fromSource,
  defineConfig({
    test: {
      include: ['src/**/*.{test,spec}.{ts,tsx}', 'tests/**/*.{test,spec}.{ts,tsx}'],
      environment: 'node',
      globals: true,
      setupFiles: ['./vitest.setup.ts'],
      coverage: {
        exclude: ['examples/**', 'src/**/*.test.ts', 'src/**/*.spec.ts', 'tests/**'],
      },
    },
  }),
);
