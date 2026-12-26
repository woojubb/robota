import { describe, expectTypeOf, it } from 'vitest';

import type { IExecutionWorkspaceEntry, IScheduledBackgroundTaskRequest } from '../index.js';

/**
 * The workspace-entry shape assertion, kept beside the type it covers.
 */
describe('execution workspace contracts', () => {
  it('an execution workspace entry carries its origin', () => {
    expectTypeOf<IExecutionWorkspaceEntry>().toHaveProperty('origin');
  });
});

/**
 * A scheduled wake inherits the host session's permissions BY DECISION. The request
 * therefore declares no `permissionPolicy`; adding one without wiring it into the woken turn would
 * be a field the runtime drops silently, which is how a test fixture came to believe it existed.
 */
describe('scheduled background task contract', () => {
  it('a scheduled request carries no permissionPolicy — the woken turn inherits the session', () => {
    expectTypeOf<IScheduledBackgroundTaskRequest>().not.toHaveProperty('permissionPolicy');
  });
});
