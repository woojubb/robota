/**
 * Keeps the page up to date: one long request after the other while the page is visible, pauses after
 * failures, and none while it is hidden, except for a short look now and then when an answer is under way.
 */
import { CallError } from './client';
import { pauseAfter, sleep } from './pausing';

const WAIT_SECONDS = 25;
/** A connection that died with a closed lid never says so. */
const GIVEN_UP_MS = 40_000;
const HIDDEN_LOOK_MS = 15_000;
/** The server answers at once when many pages wait for it. */
const NOTHING_NEW_MS = 5_000;

export interface IReaderDeps {
  /** Reads what is new and says whether there was something. */
  read(waitSeconds: number, signal: AbortSignal): Promise<boolean>;
  visible(): boolean;
  /** An answer is under way that the person waits for, perhaps behind another window. */
  expecting(): boolean;
  reached(well: boolean): void;
  signedOut(): void;
}

export interface IReader {
  begin(): void;
  /** Something happened: look again now instead of with the next answer or after the pause. */
  wake(): void;
  stop(): void;
}

export function createReader(deps: IReaderDeps): IReader {
  /** The loop that runs; a page that is put up twice must not read twice. */
  let running = 0;
  let begun = 0;
  let failures = 0;
  let round = new AbortController();

  async function readOnce(signal: AbortSignal): Promise<void> {
    const visible = deps.visible();
    const began = Date.now();
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), GIVEN_UP_MS);
    try {
      const news = await deps.read(
        visible ? WAIT_SECONDS : 0,
        AbortSignal.any([signal, limit.signal]),
      );
      failures = 0;
      deps.reached(true);
      if (!visible) await sleep(HIDDEN_LOOK_MS, signal);
      else if (!news && Date.now() - began < NOTHING_NEW_MS) await sleep(NOTHING_NEW_MS, signal);
    } finally {
      clearTimeout(timer);
    }
  }

  async function run(mine: number): Promise<void> {
    while (running === mine) {
      round = new AbortController();
      const { signal } = round;
      if (!deps.visible() && !deps.expecting()) {
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        continue;
      }
      try {
        await readOnce(signal);
      } catch (error) {
        if (signal.aborted) continue;
        if (error instanceof CallError && error.code === 'signed_out') {
          running = 0;
          return deps.signedOut();
        }
        failures += 1;
        deps.reached(false);
        await sleep(pauseAfter(failures), signal);
      }
    }
  }

  return {
    begin() {
      if (running > 0) return;
      running = begun += 1;
      void run(running);
    },
    wake: () => round.abort(),
    stop() {
      running = 0;
      round.abort();
    },
  };
}
