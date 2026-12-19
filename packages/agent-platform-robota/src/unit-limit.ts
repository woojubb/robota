import { ExecutionError } from '@robota-sdk/agent-platform';

/**
 * The tokens a text takes, estimated before a model counts them: four ASCII characters to a token, and
 * one token for every other character, which a tokenizer rarely packs together.
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) < 128) ascii += 1;
  return Math.ceil(ascii / 4) + text.length - ascii;
}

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
