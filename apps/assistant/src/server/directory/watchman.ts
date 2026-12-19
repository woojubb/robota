/** Knocks at the objects whose time to act has passed, for example because a delivery lost their alarm. */
import { errorKind } from '@robota-sdk/service-kit';

import type { IDirectoryObject, TRemote } from '../objects';
import { within } from './within';

/** A round ends before the next one begins. */
const ROUND_MS = 4 * 60_000;
const ASK_LIMIT_MS = 20_000;
/** A directory that fails this often in a row is left to the next round. */
const MOST_FAILURES = 4;
const FIRST_PAUSE_MS = 1_000;

export async function knockAtOverdue(outside: {
  /** Asked for each call: after an exception the one before is of no use any more. */
  directory(): TRemote<Pick<IDirectoryObject, 'overdue' | 'knockFailed'>>;
  wake(person: string): Promise<void>;
  now(): number;
  pause(ms: number): Promise<void>;
  log(event: string, detail: Record<string, unknown>): void;
}): Promise<void> {
  const { directory, wake, now, pause, log } = outside;
  const failed = (what: string) => (error: unknown) =>
    log('failed', { what, kind: errorKind(error) });

  async function knock(person: string): Promise<void> {
    try {
      await within(ASK_LIMIT_MS, wake(person));
    } catch (error) {
      failed('knock')(error);
      // Untold, it is knocked at again in the next round.
      await within(ASK_LIMIT_MS, directory().knockFailed(person)).catch(failed('knock failed'));
    }
  }

  const end = now() + ROUND_MS;
  let failures = 0;
  while (now() < end && failures < MOST_FAILURES) {
    try {
      const overdue = await within(ASK_LIMIT_MS, directory().overdue());
      if (overdue.length === 0) return;
      failures = 0;
      await Promise.all(overdue.map(knock));
    } catch (error) {
      failed('overdue')(error);
      await pause(FIRST_PAUSE_MS * 2 ** failures);
      failures += 1;
    }
  }
}
