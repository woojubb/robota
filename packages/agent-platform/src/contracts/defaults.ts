import type { ILimits } from './index.js';

/** Limits of a new project when the deployment configures none. */
export const DEFAULT_LIMITS: ILimits = { maxConcurrentRuns: 2, dailyUnitLimit: 200_000 };

/**
 * Limits of a project a member creates for themselves: one run at a time, because anyone may sign up. What
 * a member may use in a day is for the deployment to bound, per account, so one project may use all of it.
 */
export const MEMBER_LIMITS: ILimits = { maxConcurrentRuns: 1, dailyUnitLimit: 1_000_000 };
/** How many projects one account may own. */
export const MEMBER_PROJECTS = 3;

/** How long a run waits for its caller's answer before it fails as `expired`. */
export const ANSWER_TIMEOUT_MS = 15 * 60_000;
