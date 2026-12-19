import { ExecutionError } from '@robota-sdk/agent-platform';

export { estimateTokens } from './contract/tokens.js';

/**
 * Ends a segment before a model call whose prompt alone would take it to its allowance. The reply is not
 * counted ahead, so a segment passes its allowance by at most one reply and the estimate's error.
 */
export function checkAllowance(
  capability: 'agent.run' | 'agent.turn',
  allowance: number | undefined,
  needed: number,
): void {
  if (allowance === undefined || needed < allowance) return;
  throw new ExecutionError(
    'failed',
    'The run stopped before a model call that would use more units than its limits leave. Start a new run when they start anew, or give it less to read.',
    {
      reason: `${capability}/unit-limit`,
      // For a segment that made no call before: nothing was used, which is known, not unknown.
      usage: { units: 0, detail: {}, status: 'reported' },
    },
  );
}
