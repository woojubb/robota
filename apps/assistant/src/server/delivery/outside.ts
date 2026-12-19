/** Asks the outside world, each time with a limit: whoever does not answer holds nobody up. */
import type { IHost, TMailAnswer } from '../person/ports';
import type { IPost } from '../messages/post/mails';

const ASK_MS = 5_000;
const MAIL_MS = 20_000;

/** The answer, or `otherwise` when there is none in time or only a fault. */
export async function within<T>(ms: number, ask: () => Promise<T>, otherwise: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(otherwise), ms);
  });
  try {
    return await Promise.race([ask(), silence]);
  } catch {
    return otherwise;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** A question to the service's own directory. */
export function ask<T>(question: () => Promise<T>): Promise<T | undefined> {
  return within<T | undefined>(ASK_MS, question, undefined);
}

/** Hands one mail over. Without an answer it may have gone out. */
export function mailOut(
  host: IHost,
  kind: 'reminder' | 'letter',
  mail: IPost,
): Promise<TMailAnswer> {
  return within(MAIL_MS, () => host.mail(kind, mail), 'unknown');
}

/** After this long, nothing that was started above can still be under way. */
export const LOST_MS = 60_000;
