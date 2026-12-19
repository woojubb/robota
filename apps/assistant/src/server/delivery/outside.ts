/** Asks the outside world, each time with a limit: whoever does not answer holds nobody up. */
import { within } from '../directory/within';
import type { IPost } from '../messages/post/mails';
import type { IHost, TMailAnswer } from '../person/ports';

const ASK_MS = 5_000;
const MAIL_MS = 20_000;

/** The answer, or `otherwise` when there is none in time or only a fault. */
export async function inTime<T>(ms: number, ask: () => Promise<T>, otherwise: T): Promise<T> {
  try {
    return await within(ms, ask());
  } catch {
    return otherwise;
  }
}

/** A question to the service's own directory. */
export function ask<T>(question: () => Promise<T>): Promise<T | undefined> {
  return inTime<T | undefined>(ASK_MS, question, undefined);
}

/** Hands one mail over. Without an answer it may have gone out. */
export function mailOut(
  host: IHost,
  kind: 'reminder' | 'letter',
  mail: IPost,
): Promise<TMailAnswer> {
  return inTime(MAIL_MS, () => host.mail(kind, mail), 'unknown');
}

/** After this long, nothing that was started above can still be under way. */
export const LOST_MS = 60_000;
