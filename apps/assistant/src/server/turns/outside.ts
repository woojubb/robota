/** How the outside is waited for: with growing pauses, and knowing which refusal is final. */
import { isFinal, isRefusal } from '@robota-sdk/agent-platform/caller';
import { PlatformApiError } from '@robota-sdk/agent-platform/client';

import type { TErrorCode } from '../../shared/contract';

export interface IFault {
  /** Trying again changes nothing. */
  final: boolean;
  reason: TErrorCode;
  /** The limit that refused starts over then. */
  resetsAt?: number;
}

/** What to make of a call that failed. Everything that is not certain to fail again is tried again. */
export function faultOf(error: unknown): IFault {
  const at = error instanceof PlatformApiError ? Date.parse(error.resetsAt ?? '') : Number.NaN;
  if (isRefusal(error, 'quota_exceeded') && !Number.isNaN(at))
    return { final: false, reason: 'service_daily_limit', resetsAt: at };
  return {
    final: isFinal(error),
    reason: 'unavailable',
  };
}

export { pauseAfter } from '@robota-sdk/agent-platform/caller';
