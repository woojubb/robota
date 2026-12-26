import { requireTimerLimit } from '@robota-sdk/agent-core';

import { BackgroundTaskError } from './types.js';

import type { TBackgroundTaskRequest } from './types.js';

/**
 * The one rule for how long a background task may take: zero is no limit, and any other value has to be
 * one a timer can hold. Returns `ms` unchanged, or throws a `ConfigurationError` that names `option`.
 */
export function requireTimerLimitOrNone(option: string, ms: number): number {
  return ms === 0 ? ms : requireTimerLimit(option, ms);
}

/**
 * The limits of a request that a timer enforces, by the kind of its task. A tool call that was handed
 * over has none: the client that made the call enforces its limit, and `maxRuntimeMs` only reports what
 * was left of it, which can be nothing.
 */
const ENFORCED_LIMITS = {
  agent: ['idleTimeoutMs', 'timeoutMs', 'maxRuntimeMs'],
  process: ['timeoutMs'],
  scheduled: ['timeoutMs'],
  'tool-invocation': [],
} as const satisfies Record<
  TBackgroundTaskRequest['kind'],
  readonly ('idleTimeoutMs' | 'timeoutMs' | 'maxRuntimeMs')[]
>;

/** Refuses a request with a limit no timer can hold, as the invalid request it is. */
export function requireTaskTimeLimits(request: TBackgroundTaskRequest): void {
  for (const option of ENFORCED_LIMITS[request.kind]) {
    const ms = request[option];
    if (ms === undefined) continue;
    try {
      requireTimerLimitOrNone(option, ms);
    } catch (error) {
      throw new BackgroundTaskError(
        'validation',
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
