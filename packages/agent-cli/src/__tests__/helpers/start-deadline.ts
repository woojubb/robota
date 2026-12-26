/**
 * A start deadline that never fires. A test that starts a real runtime follows what the runtime does,
 * its readiness or its exit; only the test's own limit ends one that does neither.
 */
export function noStartDeadline(): AbortSignal {
  return new AbortController().signal;
}

/** The longest timer for a test that calls the transport directly to complete a pair or open a link. */
export const NO_TIMEOUT = { timeoutMs: 2 ** 31 - 1 } as const;

/** The same for a request of the MCP client, which gives up after a minute when nothing is said. */
export const NO_REQUEST_TIMEOUT = { timeout: 2 ** 31 - 1 } as const;
