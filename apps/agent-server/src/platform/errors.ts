import type { TErrorCode } from '../contracts/index.js';

/** A refusal the caller can act on; the API layer maps the code to an HTTP status. */
export class PlatformError extends Error {
  constructor(
    readonly code: TErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PlatformError';
  }
}
