import { defineConfig, mergeConfig } from 'vitest/config';

import { fromSource } from '../../vitest.shared';

// The app runs on the workspace SDK sources (the `source` export condition), so tests need no
// prior build of every SDK package. A product module such as `agent-local-host` pins published
// copies of core, framework, session, interface and transport; most ship a build but no sources for
// that condition to name, so the app's workspace copies answer their imports and one copy runs (the
// bin's source-first resolver instead lets such a pin run from its shipped build).
export default mergeConfig(
  fromSource,
  defineConfig({
    resolve: {
      dedupe: [
        '@robota-sdk/agent-core',
        '@robota-sdk/agent-framework',
        '@robota-sdk/agent-interface',
        '@robota-sdk/agent-session',
        '@robota-sdk/agent-transport',
      ],
    },
    test: {
      globals: true,
      environment: 'node',
      include: ['src/**/*.test.ts'],
      exclude: ['node_modules', 'dist'],
      setupFiles: ['./src/testing/browser-directories.ts'],
      pool: 'forks',
      fileParallelism: false,
      server: { deps: { inline: [/@robota-sdk\//] } },
    },
  }),
);
