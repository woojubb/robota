import { readStored, writeStored } from '../../locale';
import { CODE_REQUESTS as KEY } from '../leaving';

/** A code that was asked for: it opens a session only together with the request it was mailed for. */
export interface ICodeRequestKept {
  email: string;
  requestId: string;
  askedAt: number;
  /** The server said that nothing can be opened with this one: its code is used up, or was never mailed. */
  over?: boolean;
}

/** How long a mailed code works. */
export const CODE_LIFETIME_MS = 10 * 60_000;
/** The server mails one code a minute to an address; another request before that brings none. */
export const RESEND_MS = 60_000;

const isKept = (value: unknown): value is ICodeRequestKept => {
  const { email, requestId, askedAt } = (value ?? {}) as Partial<ICodeRequestKept>;
  return typeof email === 'string' && typeof requestId === 'string' && typeof askedAt === 'number';
};

/** The requests of one address whose codes can still live, newest first as they are in `requests`. */
export function requestsOf(
  requests: readonly ICodeRequestKept[],
  email: string,
  now = Date.now(),
): ICodeRequestKept[] {
  const address = email.toLowerCase();
  return requests.filter(
    (request) =>
      request.email.toLowerCase() === address && now - request.askedAt < CODE_LIFETIME_MS,
  );
}

/**
 * The requests are kept in this browser tab while the mail is read, so that a reload, or a phone that
 * drops the tab meanwhile, does not cost another code. All of the last ten minutes are kept: the server
 * does not say when a request brought no mail, and then the code of an earlier one is the one that works.
 */
export function keepCodeRequests(requests: readonly ICodeRequestKept[]): void {
  const usable = requests.some(({ over }) => !over);
  writeStored('session', KEY, usable ? JSON.stringify(requests) : null);
}

/** The requests of the address the person was signing in with; none when no code can work any more. */
export function keptCodeRequests(now = Date.now()): ICodeRequestKept[] {
  let kept: unknown;
  try {
    kept = JSON.parse(readStored('session', KEY) ?? '[]');
  } catch {
    // Not ours to read; asking for a code writes it anew.
  }
  const requests = Array.isArray(kept) ? kept.filter(isKept) : [];
  const [newest] = requests;
  const live = newest ? requestsOf(requests, newest.email, now) : [];
  if (live.some(({ over }) => !over)) return live;
  keepCodeRequests([]);
  return [];
}
