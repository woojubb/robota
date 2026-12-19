/** How the outside is waited for: with growing pauses, and knowing which refusal is final. */
import { PlatformError } from '@robota-sdk/service-kit';

import type { TErrorCode } from '../../shared/contract';

const LONGEST_PAUSE_MS = 15 * 60_000;

/** 1, 2, 4 ... seconds: within two minutes at first, then up to a quarter of an hour. */
export const pauseAfter = (tries: number): number =>
  Math.min(1_000 * 2 ** Math.min(tries, 20), LONGEST_PAUSE_MS);

export interface IFault {
  /** Trying again changes nothing. */
  final: boolean;
  reason: TErrorCode;
  /** The limit that refused starts over then. */
  resetsAt?: number;
}

/** What to make of a call that failed. Everything that is not certain to fail again is tried again. */
export function faultOf(error: unknown): IFault {
  const { code, resetsAt } = (error ?? {}) as { code?: unknown; resetsAt?: unknown };
  const at = typeof resetsAt === 'string' ? Date.parse(resetsAt) : Number.NaN;
  if (code === 'quota_exceeded' && !Number.isNaN(at))
    return { final: false, reason: 'service_daily_limit', resetsAt: at };
  return {
    final: isRefusal(error, 'invalid_request', 'payload_too_large', 'not_found'),
    reason: 'unavailable',
  };
}

export const isRefusal = (error: unknown, ...codes: string[]): boolean =>
  error instanceof PlatformError && codes.includes(error.code);
