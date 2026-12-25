import { defineConfig } from 'vitest/config';

import { HANG_BOUND_MS } from '../../vitest.hang-bound';

/** The shell's own logic (sidecar spawn, supervision) runs under node; the page is tested in agent-gui-web. */
export default defineConfig({
  test: {
    include: ['electron/**/*.test.ts', 'e2e/**/*.test.mjs'],
    environment: 'node',
    testTimeout: HANG_BOUND_MS,
    hookTimeout: HANG_BOUND_MS,
  },
});
