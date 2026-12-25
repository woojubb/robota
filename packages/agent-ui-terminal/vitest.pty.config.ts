import { defineConfig, mergeConfig } from 'vitest/config';

import { fromSource } from '../../vitest.shared';

/**
 * Dedicated PTY project: real-terminal TUI suites against the built
 * CLI binary. Excluded from the default test run (`*.ptytest.ts` is outside the
 * default include); run via `pnpm --filter @robota-sdk/agent-ui-terminal test:pty`
 * after building @robota-sdk/agent-cli. The workspace packages a suite imports for its own
 * assertions resolve from source, so that one build is all the project needs.
 */
export default mergeConfig(
  fromSource,
  defineConfig({
    test: {
      include: ['src/**/*.ptytest.ts'],
      fileParallelism: false,
    },
  }),
);
