import { defineConfig, mergeConfig } from 'vitest/config';

import { fromProductSource } from '../../vitest.shared';

/** The shell's own logic (sidecar spawn, supervision) runs under node; the page is tested in agent-gui-web. */
export default mergeConfig(
  fromProductSource,
  defineConfig({
    test: {
      include: ['electron/**/*.test.ts', 'e2e/**/*.test.mjs'],
      environment: 'node',
    },
  }),
);
