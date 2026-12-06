import type { ILimits } from '../contracts/index.js';

export type TRefusal = 'concurrency' | 'daily_units';

/** Whether one more run fits the project's limits, given what it already has active and spent today. */
export function checkAdmission(input: {
  activeRuns: number;
  unitsToday: number;
  limits: ILimits;
}): TRefusal | undefined {
  if (input.activeRuns >= input.limits.maxConcurrentRuns) return 'concurrency';
  if (input.unitsToday >= input.limits.dailyUnitLimit) return 'daily_units';
  return undefined;
}
