export function parseParallelToolCalls(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new Error('parallelToolCalls must be a boolean');
  }
  return value;
}

export function parallelToolCallsWire(policy: boolean | undefined): {
  parallel_tool_calls?: boolean;
} {
  return policy === undefined ? {} : { parallel_tool_calls: policy };
}
