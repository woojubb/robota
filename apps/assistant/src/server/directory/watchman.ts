/** Knocks at the objects whose time to act has passed, for example because a delivery lost their alarm. */
import { within } from './within';

/** A round ends before the next one begins. */
const ROUND_MS = 4 * 60_000;
const KNOCK_LIMIT_MS = 20_000;

export async function knockAtOverdue(outside: {
  directory: { overdue(): Promise<string[]>; knockFailed(person: string): Promise<void> };
  wake(person: string): Promise<void>;
  now(): number;
  log(event: string, detail: Record<string, unknown>): void;
}): Promise<void> {
  const { directory, wake, now, log } = outside;
  const end = now() + ROUND_MS;
  async function knock(person: string): Promise<void> {
    try {
      await within(KNOCK_LIMIT_MS, wake(person));
    } catch (error) {
      log('failed', { what: 'knock', kind: error instanceof Error ? error.name : 'unknown' });
      await directory.knockFailed(person);
    }
  }
  while (now() < end) {
    const overdue = await directory.overdue();
    if (overdue.length === 0) return;
    await Promise.all(overdue.map(knock));
  }
}
