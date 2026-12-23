import { AgentRuntimeError } from '@robota-sdk/agent-core';

/** A forked skill was run in a session that has no agent runtime to fork into. */
export class ForkExecutionUnavailableError extends AgentRuntimeError {
  readonly code = 'FORK_EXECUTION_UNAVAILABLE';
  readonly category = 'system' as const;
  readonly recoverable = false;

  constructor() {
    super('Fork execution is not available. Agent runtime deps may not be initialized.');
  }
}
