import { defineConfig, mergeConfig } from 'vitest/config';

import { fromSource } from '../../vitest.shared';
export default mergeConfig(
  fromSource,
  defineConfig({
    test: {
      globals: true,
      environment: 'node',
      include: ['src/**/*.test.ts', 'cloudflare/**/*.test.ts', 'scripts/**/*.test.ts'],
      exclude: ['node_modules', 'dist'],
      pool: 'forks',
      fileParallelism: false,
      server: { deps: { inline: [/@ai-sdk\/|\/ai\//] } },
    },
  }),
);
