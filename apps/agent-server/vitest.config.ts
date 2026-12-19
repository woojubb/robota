import { defineConfig, mergeConfig } from 'vitest/config';

import { resourceCeiling } from '../../vitest.shared';
export default mergeConfig(
  resourceCeiling,
  defineConfig({
    resolve: { conditions: ['source'] },
    ssr: { resolve: { conditions: ['source'], externalConditions: ['source'] } },
    test: {
      globals: true,
      environment: 'node',
      include: ['src/**/*.test.ts', 'cloudflare/**/*.test.ts', 'scripts/**/*.test.ts'],
      exclude: ['node_modules', 'dist'],
      testTimeout: 30_000,
      pool: 'forks',
      fileParallelism: false,
      server: {
        deps: {
          inline: [
            /@robota-sdk\//,
            /@modelcontextprotocol\//,
            /@ai-sdk\//,
            /\/ai\//,
            /eventsource/,
          ],
        },
      },
    },
  }),
);
