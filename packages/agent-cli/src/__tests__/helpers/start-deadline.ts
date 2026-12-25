/**
 * A start deadline that never fires. A test that starts a real runtime follows what the runtime does,
 * its readiness or its exit; only the test's own limit ends one that does neither.
 */
export function noStartDeadline(): AbortSignal {
  return new AbortController().signal;
}

/** The same for a test that completes a runtime's pair itself: the exchange takes a number, so the longest there is. */
export const NO_PAIR_DEADLINE = { timeoutMs: 2 ** 31 - 1 } as const;
