import type { ILimits, TLimitReason } from '../contracts/index.js';

/** The default admission rule: active runs across the project, units per capability per day. */
export function checkAdmission(input: {
  activeRuns: number;
  unitsToday: number;
  limits: ILimits;
}): Extract<TLimitReason, 'project-runs' | 'project-units'> | undefined {
  if (input.activeRuns >= input.limits.maxConcurrentRuns) return 'project-runs';
  if (input.unitsToday >= input.limits.dailyUnitLimit) return 'project-units';
  return undefined;
}
