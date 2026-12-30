import { RoundtableError } from './errors';

export function leaseExpiry(now: number, leaseMs: number): number {
  const expiry = now + leaseMs;
  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0 || !Number.isSafeInteger(expiry)) {
    throw new RoundtableError(
      'invalid-config',
      'Lease duration and clock must produce a finite expiry',
    );
  }
  return expiry;
}
