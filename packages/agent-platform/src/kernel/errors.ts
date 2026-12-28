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

/** What a refusal says beyond its code and message; it travels to the caller with them. */
export interface IErrorDetail {
  reason?: string;
  resetsAt?: string;
}

/** Only an explicit option policy makes a forbidden submission definitive for retries and cleanup. */
export function isOptionRefusal(code: string, reason?: string): boolean {
  return (
    code === 'forbidden' && (reason === 'project_restricted' || reason === 'deployment_disabled')
  );
}

export class DomainError extends Error {
  constructor(
    readonly code: TErrorCode,
    message: string,
    readonly detail: IErrorDetail = {},
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
