import { NO_TIMEOUT } from '../../__tests__/helpers/start-deadline.js';
import { createMigrationSteps } from '../secure-migrate.js';

import type { IStoreMigrationStepOptions } from '../migration-steps.js';

/**
 * The steps `secure migrate` runs, for a test: they wait for the git child that probes a project root
 * until it ends, and look for leftovers in the test's own `temporaryDirectory`, never the shared one.
 */
export function patientMigrationSteps(
  options: IStoreMigrationStepOptions & { readonly temporaryDirectory: string },
): ReturnType<typeof createMigrationSteps> {
  return createMigrationSteps({ statTimeoutMs: NO_TIMEOUT.timeoutMs, ...options });
}
