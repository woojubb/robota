export const ERROR_CODES = [
  'invalid_request',
  'unauthenticated',
  'forbidden',
  'not_found',
  'run_conflict',
  'quota_exceeded',
  'project_suspended',
  'model_not_allowed',
  'provider_unavailable',
  'payload_too_large',
  'internal',
] as const;
export type TErrorCode = (typeof ERROR_CODES)[number];

/** A refusal the caller can act on. Transports map the code to their own status; the rules only name it. */
export class DomainError extends Error {
  constructor(
    readonly code: TErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
