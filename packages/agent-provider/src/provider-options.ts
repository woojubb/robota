import type { TUniversalValue } from '@robota-sdk/agent-core';

export function readOptionRecord(
  value: TUniversalValue | undefined,
): Record<string, TUniversalValue> | undefined {
  if (value === null || value === undefined || value instanceof Date || Array.isArray(value)) {
    return undefined;
  }
  return typeof value === 'object' ? value : undefined;
}
