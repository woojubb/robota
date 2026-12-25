/**
 * A start deadline that never fires. A test that starts a real runtime follows what the runtime does,
 * its readiness or its exit; only the test's own limit ends one that does neither.
 */
export function noStartDeadline(): AbortSignal {
  return new AbortController().signal;
}

/** The same for a test that completes a runtime's pair or opens its link itself: those take a number, so the longest there is. */
export const NO_TIMEOUT = { timeoutMs: 2 ** 31 - 1 } as const;
