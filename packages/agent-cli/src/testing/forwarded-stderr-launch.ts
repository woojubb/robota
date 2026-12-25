import { fileURLToPath } from 'node:url';

import { noStartDeadline } from '../__tests__/helpers/start-deadline.js';
import { launchForwardedRuntime } from '../session-inventory/supervised-session-launch.js';
import { resolveCliRuntimeContext } from '../startup/product-bootstrap.js';

const runtime = resolveCliRuntimeContext({ environment: process.env });
try {
  await launchForwardedRuntime(process.cwd(), {
    productRuntime: runtime,
    entrypoint: fileURLToPath(new URL('./forwarded-stderr-child.mjs', import.meta.url)),
    env: { PATH: process.env.PATH },
    spawnerFd: 4,
    // The test reads why the child failed; a start that runs out of time would say something else.
    deadline: noStartDeadline(),
    prepareEnvironment: async () => ({ environment: { REFERENCE_ONLY: 'synthetic-sensitive-reference-value', REFERENCE_TWO: 'xY' }, availableCredentialNames: [] }),
  });
} catch (error) {
  // Left only once the report has gone: a message still unsent when the process ends can be lost.
  process.send?.({ error: error instanceof Error ? error.message : 'failed' }, undefined, undefined, () => process.exit(0));
}
