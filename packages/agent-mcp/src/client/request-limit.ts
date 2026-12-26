import { requireTimerLimit } from '@robota-sdk/agent-core';

/** Refuses a request's own `timeoutMs` that no timer can hold; an absent one is the session's to choose. */
export function requireRequestLimit(options: { readonly timeoutMs?: number } | undefined): void {
  if (options?.timeoutMs !== undefined) requireTimerLimit('timeoutMs', options.timeoutMs);
}
