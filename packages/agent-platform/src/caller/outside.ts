/** How the outside is waited for: with growing pauses, and knowing which refusal is final. */
import { PlatformApiError } from '../client/client.js';
import { isOptionRefusal } from '../kernel/errors.js';

const LONGEST_PAUSE_MS = 15 * 60_000;

/** 1, 2, 4 ... seconds: within two minutes at first, then up to a quarter of an hour. */
export const pauseAfter = (tries: number): number =>
  Math.min(1_000 * 2 ** Math.min(tries, 20), LONGEST_PAUSE_MS);

export const isRefusal = (error: unknown, ...codes: PlatformApiError['code'][]): boolean =>
  error instanceof PlatformApiError && codes.includes(error.code);

/** For a run that may not have arrived, or that is gone: there is none. */
export function noneWhenGone(error: unknown): undefined {
  if (!isRefusal(error, 'not_found')) throw error;
}

/** Failures that another attempt cannot change. Everything else is tried within the caller's deadline. */
export const isFinal = (error: unknown): boolean =>
  isRefusal(error, 'invalid_request', 'payload_too_large', 'not_found') ||
  (error instanceof PlatformApiError && isOptionRefusal(error.code, error.reason));
