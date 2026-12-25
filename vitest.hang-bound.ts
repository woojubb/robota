/**
 * The one bound after which a test or hook is taken to hang, the same for every suite and platform.
 * It is not a speed allowance, so it is never tuned to a measured duration; a case that needs longer
 * states why at that case.
 */
export const HANG_BOUND_MS = 120_000;
