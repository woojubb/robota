// The loopback qualification suite against agent-core and agent-session SOURCE (see vitest.source.config.ts).
import { defineConfig } from 'vitest/config';
const W = `${process.env.ROBOTA_REPO}/packages`;
export default defineConfig({
  root: W + '/agent-provider-native-runtime',
  resolve: {
    alias: [
      { find: /^@robota-sdk\/agent-core$/, replacement: W + '/agent-core/src/index.ts' },
      { find: /^@robota-sdk\/agent-core\/node$/, replacement: W + '/agent-core/src/node.ts' },
      { find: /^@robota-sdk\/agent-session$/, replacement: W + '/agent-session/src/index.ts' },
      { find: /^@robota-sdk\/agent-session\/node$/, replacement: W + '/agent-session/src/node.ts' },
    ],
    conditions: ['source', 'import', 'module', 'node', 'default'],
  },
  test: { include: ['src/qualification/**/*.qualify.ts'], environment: 'node', testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false },
});
