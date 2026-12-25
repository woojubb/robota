/**
 * Awaits `signal` from a run that is still going: a run that fails, or ends, before the signal is
 * reported as such instead of leaving the wait to the test's time limit.
 */
export function unlessEnded<TValue>(
  signal: Promise<TValue>,
  run: Promise<unknown>,
): Promise<TValue> {
  return Promise.race([
    signal,
    run.then((): never => {
      throw new Error('The run ended before what the test awaited.');
    }),
  ]);
}
