import { defineConfig, mergeConfig } from 'vitest/config';

import { fromProductSource } from '../../vitest.shared';

export default mergeConfig(
  fromProductSource,
  defineConfig({
    test: {
      environment: 'node',
      // Ink needs the native Node console constructor when it patches terminal output.
      disableConsoleIntercept: true,
      server: { deps: { inline: [/@robota-sdk\/workflows/] } },
      globals: true,
      coverage: {
        provider: 'v8',
        reporter: ['text', 'json', 'html'],
        exclude: ['dist/**', 'node_modules/**', 'examples/**', '**/*.test.ts', '**/*.spec.ts'],
      },
    },
  }),
);
