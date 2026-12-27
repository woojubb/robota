import { createIdResolver } from 'vite';
import { defineConfig, mergeConfig } from 'vitest/config';

import { fromSource } from '../../vitest.shared';

// Match the launcher. Imported pins and their dependencies run their shipped builds.
let installed: ReturnType<typeof createIdResolver>;
export default mergeConfig(
  fromSource,
  defineConfig({
    plugins: [{
      name: 'local-host-sdk-pins',
      enforce: 'pre',
      resolveId(id, importer) {
        if (!id.startsWith('@robota-sdk/') || !importer?.match(/\/(packages\/agent-local-host|node_modules)\//u)) return;
        installed ??= createIdResolver(this.environment.getTopLevelConfig(), { conditions: ['node'] });
        return installed(this.environment, id, importer);
      },
    }],
    test: {
      globals: true,
      environment: 'node',
      include: ['src/**/*.test.ts'],
      exclude: ['node_modules', 'dist'],
      setupFiles: ['./src/testing/browser-directories.ts'],
      server: { deps: { inline: [/@robota-sdk\//] } },
    },
  }),
);
