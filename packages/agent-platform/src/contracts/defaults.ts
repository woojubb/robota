import type { ILimits } from './index.js';

/** Limits of a new project when the deployment configures none. */
export const DEFAULT_LIMITS: ILimits = { maxConcurrentRuns: 2, dailyUnitLimit: 200_000 };

/** Limits of a project a member creates for themselves, low because anyone may sign up. */
export const MEMBER_LIMITS: ILimits = { maxConcurrentRuns: 1, dailyUnitLimit: 20_000 };
