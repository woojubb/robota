import { defineConfig, mergeConfig } from 'vitest/config';

import { fromSource } from '../../vitest.shared';

export default mergeConfig(
  fromSource,
  defineConfig({
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
      setupFiles: ['./src/web/__tests__/setup.ts'],
    },
  }),
);
