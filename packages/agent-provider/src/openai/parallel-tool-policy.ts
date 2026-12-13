import { parseParallelToolCalls } from '../openai-compatible/index';

/** The policy as the OpenAI provider accepts it: a boolean, on an API surface it supports. */
export function parseOpenAIParallelToolCalls(
  value: unknown,
  apiSurface: unknown,
): boolean | undefined {
  const policy = parseParallelToolCalls(value);
  if (
    policy !== undefined &&
    apiSurface !== undefined &&
    apiSurface !== 'chat-completions' &&
    apiSurface !== 'responses'
  ) {
    throw new Error('parallelToolCalls requires a supported OpenAI API surface');
  }
  return policy;
}

export function assertParallelToolCallsExecutor(
  policy: boolean | undefined,
  hasExecutor: boolean,
): void {
  if (policy !== undefined && hasExecutor) {
    throw new Error('parallelToolCalls cannot be used with an executor');
  }
}
