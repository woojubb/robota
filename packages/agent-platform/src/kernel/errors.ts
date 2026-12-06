/** Refusals a caller can act on. Transports map each code to their own status; the rules only name it. */
export const ERROR_CODES = [
  'invalid_request',
  'unauthenticated',
  'forbidden',
  'not_found',
  'run_conflict',
  'quota_exceeded',
  'project_suspended',
  'capability_unavailable',
  'payload_too_large',
  'unsupported_command',
  'internal',
] as const;
export type TErrorCode = (typeof ERROR_CODES)[number];

export class DomainError extends Error {
  constructor(
    readonly code: TErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
