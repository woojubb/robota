import { defineConfig, mergeConfig } from 'vitest/config';

import { resourceCeiling } from '../../vitest.shared';

/** The built entries, resolved as a consumer resolves them: `test:dist`, straight after a build. */
export default mergeConfig(
  resourceCeiling,
  defineConfig({ test: { include: ['src/**/*.disttest.ts'], environment: 'node' } }),
);
