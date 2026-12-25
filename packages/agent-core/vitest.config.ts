import { defineConfig, mergeConfig } from 'vitest/config';

import { resourceCeiling } from '../../vitest.shared';

export default mergeConfig(
  resourceCeiling,
  defineConfig({
    test: {
      globals: true,
      include: ['src/**/*.{test,spec}.{ts,tsx}', 'tests/**/*.{test,spec}.{ts,tsx}'],
      environment: 'node',
      typecheck: {
        tsconfig: './tsconfig.test.json',
      },
      coverage: {
        exclude: [
          'examples/**',
          'src/index.ts',
          'src/*/index.ts',
          'src/*/*/index.ts',
          'src/*/*/*/index.ts',
          'src/interfaces/**',
          'src/schemas/**',
        ],
      },
    },
  }),
);
