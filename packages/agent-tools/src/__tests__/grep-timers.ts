import type { IGrepTimers } from '../builtins/isolated-grep-search.js';

/** A deadline that never passes: what a search finds must not depend on how fast it is found. */
export const NO_DEADLINE: IGrepTimers = { setTimer: () => ({ clear: () => undefined }) };
