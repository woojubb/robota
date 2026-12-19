/** Waiting that can be cut short, and how long to wait after a failure. */
const SECOND = 1_000;
const LONGEST_MS = 30 * SECOND;

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/** Twice as long each time, with a random part so that not every page comes back at once. */
export function pauseAfter(failures: number, longestMs = LONGEST_MS): number {
  const pause = Math.min(SECOND * 2 ** (failures - 1), longestMs);
  return Math.max(SECOND, pause * (0.7 + Math.random() * 0.3));
}
