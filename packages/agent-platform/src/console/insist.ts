/**
 * A request that got no answer is not a refusal: the run may have been accepted and may be working. So
 * it is sent again, which is safe, since a run id and an action id are each acted on once.
 */
import { PlatformApiError } from '../client/client.js';
import type { IRunView } from '../contracts/index.js';

/** Whether nothing is known of what became of the request: no connection, or a server that broke down. */
export const isUnanswered = (error: unknown): boolean =>
  error instanceof PlatformApiError && (error.code === 'network' || error.code === 'internal');

const LONGEST_PAUSE_MS = 15_000;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends until there is an answer, pausing longer each time. A refusal is thrown at once, and so is the
 * last failure after `tries`. Undefined once nobody is looking any more (`going`).
 */
export async function insist<T>(
  send: () => Promise<T>,
  options: {
    /** Told at each failure, before the pause. */
    lost: () => void;
    going: () => boolean;
    tries?: number;
    wait?: (ms: number) => Promise<void>;
  },
): Promise<T | undefined> {
  const { lost, going, tries = Infinity, wait = sleep } = options;
  for (let tried = 1; ; tried += 1) {
    try {
      return await send();
    } catch (error) {
      if (!isUnanswered(error) || tried >= tries) throw error;
      lost();
      await wait(Math.min(1_000 * 2 ** (tried - 1), LONGEST_PAUSE_MS));
      if (!going()) return undefined;
    }
  }
}

/**
 * Answers a run's action. When the reply is lost, or a second try is refused because the first arrived,
 * the run itself tells: if it no longer waits on this action, the answer was taken.
 */
export async function answerOnce(
  actionId: string,
  send: () => Promise<IRunView>,
  read: () => Promise<IRunView>,
): Promise<IRunView> {
  try {
    return await send();
  } catch (error) {
    const unsure =
      isUnanswered(error) || (error instanceof PlatformApiError && error.code === 'run_conflict');
    const run = unsure ? await read().catch(() => undefined) : undefined;
    if (run && run.action?.id !== actionId) return run;
    throw error;
  }
}
