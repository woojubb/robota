/** Typed failures of the control plane. Messages never carry a secret value. */
export type HostErrorCode =
  | 'config-invalid'
  | 'bad-request'
  | 'invalid-input'
  | 'refused'
  | 'not-found'
  | 'conflict'
  | 'confirmation-required'
  | 'busy'
  /** The unit still has admitted work; retry once it has settled. */
  | 'unit-busy'
  /** The unit would not take a live change: its image or start predates it. */
  | 'unit-unsupported'
  /** Another operation, or a step of this one that failed, holds the unit; retry once that ends. */
  | 'unit-conflict'
  /** The unit rejected the request itself: wrong key, generation, account, age or clock. */
  | 'unit-denied'
  | 'guard-unverified'
  | 'runtime-failed'
  | 'store-corrupt'
  | 'secret-missing';

/** Codes that mean the request was turned down, as opposed to something that broke. */
export const REFUSAL_CODES: ReadonlySet<HostErrorCode> = new Set<HostErrorCode>([
  'bad-request',
  'invalid-input',
  'refused',
  'not-found',
  'conflict',
  'confirmation-required',
  'busy',
  'unit-busy',
  'unit-unsupported',
  'unit-conflict',
  'unit-denied',
  'guard-unverified',
]);

export class HostError extends Error {
  constructor(
    readonly code: HostErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'HostError';
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const REDACTED = '[redacted]';

/** Replaces every occurrence of a known secret value, so an error from below cannot carry one out. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) out = out.split(secret).join(REDACTED);
  }
  return out;
}
