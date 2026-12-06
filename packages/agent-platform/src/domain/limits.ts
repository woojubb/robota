import type { ILimits } from '../contracts/index.js';

export type TRefusal = 'concurrency' | 'daily_units';

/** The default admission rule: active runs across the project, units per capability per day. */
export function checkAdmission(input: {
  activeRuns: number;
  unitsToday: number;
  limits: ILimits;
}): TRefusal | undefined {
  if (input.activeRuns >= input.limits.maxConcurrentRuns) return 'concurrency';
  if (input.unitsToday >= input.limits.dailyUnitLimit) return 'daily_units';
  return undefined;
}
