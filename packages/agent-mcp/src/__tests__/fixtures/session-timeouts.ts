/**
 * Deadlines for a session whose deadline is not what the test is about. They are longer than any
 * test may run, so a hang ends at the test's own timeout and a slow machine never ends a session.
 */

/** The longest budget the stdio authority accepts, which caps a stdio session's own. */
export const HANG_ONLY_MS = 120_000;

export const HANG_ONLY_TIMEOUTS = { startupMs: HANG_ONLY_MS, perCallMs: HANG_ONLY_MS } as const;
