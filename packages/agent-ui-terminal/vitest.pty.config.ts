import { defineConfig } from 'vitest/config';

import { HANG_BOUND_MS } from '../../vitest.hang-bound';

/**
 * Dedicated PTY project: real-terminal TUI suites against the built
 * CLI binary. Excluded from the default test run (`*.ptytest.ts` is outside the
 * default include); run via `pnpm --filter @robota-sdk/agent-ui-terminal test:pty`
 * after building @robota-sdk/agent-cli. The workspace packages a suite imports for its own
 * assertions resolve from source, so that one build is all the project needs.
 */
export default defineConfig({
  ssr: { resolve: { conditions: ['source'] } },
  test: {
    include: ['src/**/*.ptytest.ts'],
    testTimeout: HANG_BOUND_MS,
    hookTimeout: HANG_BOUND_MS,
    pool: 'forks',
    fileParallelism: false,
  },
});
