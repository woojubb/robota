import { defineConfig, mergeConfig } from 'vitest/config';

import { fromSource } from '../../vitest.shared';

export default mergeConfig(
  fromSource,
  defineConfig({
    // The replay provider pins published copies, which ship no sources; this package's copies answer it.
    resolve: { dedupe: ['@robota-sdk/agent-core', '@robota-sdk/agent-session'] },
    test: {
      environment: 'node',
      globals: true,
      coverage: {
        provider: 'v8',
        reporter: ['text', 'json', 'html'],
        exclude: ['dist/**', 'node_modules/**', 'examples/**', '**/*.test.ts', '**/*.spec.ts'],
      },
    },
  }),
);
