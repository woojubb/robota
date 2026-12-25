/**
 * The entry a source run starts its workspace-root broker with. A built CLI re-enters itself, where
 * nothing is compiled; from source, `bin.ts` would compile and link the whole CLI for each broker.
 */
import { hardenProductProcess } from './process-hardening.js';
import { serveInternalRootBroker } from './startup/workspace-root-broker-serve.js';
import { writeForProgram } from './terminal-output/for-program.js';

// Same first step as the CLI executable: this process is one of the product's own.
hardenProductProcess();
serveInternalRootBroker(process.argv)?.catch((error: unknown) => {
  writeForProgram('launcher-log', `${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
