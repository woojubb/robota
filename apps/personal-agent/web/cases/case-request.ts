import { boundedRequest } from '../shell/bounded-request.js';

/** Bound a case setting or thread request even when the remote call does not settle. */
export function caseRequest<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return boundedRequest(run, 'The case request took too long');
}
