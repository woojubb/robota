import { vi, type Mock } from 'vitest';

export interface IAdmissionOutcome {
  /** Settles with the first verdict reported. */
  readonly outcome: Promise<'accepted' | 'refused'>;
  readonly onAccept: Mock<() => void>;
  readonly onReject: Mock<() => void>;
}

/**
 * The pair of callbacks a gate reports its verdict to, as a promise to await. Either verdict settles
 * it, so a case that gets the wrong one fails on the value instead of waiting for the right one.
 */
export function admissionOutcome(): IAdmissionOutcome {
  const { promise, resolve } = Promise.withResolvers<'accepted' | 'refused'>();
  return {
    outcome: promise,
    onAccept: vi.fn(() => resolve('accepted')),
    onReject: vi.fn(() => resolve('refused')),
  };
}
