/**
 * Deadlines for a session whose deadline is not what the test is about. The test's own hang bound is
 * no longer than they are and starts before any session, so it is the one that ends a hang, and a
 * slow machine never ends a session.
 */

/** The longest budget the stdio authority accepts, which caps a stdio session's own. */
export const HANG_ONLY_MS = 120_000;

export const HANG_ONLY_TIMEOUTS = { startupMs: HANG_ONLY_MS, perCallMs: HANG_ONLY_MS } as const;
