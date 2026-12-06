import type { ILimits } from './index.js';

/** Limits of a new project when the deployment configures none. */
export const DEFAULT_LIMITS: ILimits = { maxConcurrentRuns: 2, dailyUnitLimit: 200_000 };
