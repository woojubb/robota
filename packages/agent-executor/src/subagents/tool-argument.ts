import type { TToolArgs } from '@robota-sdk/agent-core';

/** The first argument shown on subagent progress events, before surface-specific truncation. */
export function firstSubagentToolArgument(toolArgs?: TToolArgs): string | undefined {
  if (!toolArgs) return undefined;
  const firstValue = Object.values(toolArgs)[0];
  if (firstValue === undefined) return undefined;
  return typeof firstValue === 'object' ? JSON.stringify(firstValue) : String(firstValue);
}
