import { defineConfig, mergeConfig } from 'vitest/config';

import { resourceCeiling } from '../../vitest.shared';

/** The loopback qualification runs the real pinned executable; it is never part of `test`. */
export default mergeConfig(
  resourceCeiling,
  defineConfig({
    test: {
      include: ['src/qualification/**/*.qualify.ts'],
      environment: 'node',
      fileParallelism: false,
    },
  }),
);
