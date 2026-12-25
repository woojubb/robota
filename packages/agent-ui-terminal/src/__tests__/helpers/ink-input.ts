/**
 * Drives a component through Ink by what it waits for, never by a guessed duration.
 *
 * - A render: every step runs inside React's `act`, which resolves once React has nothing left to
 *   render and no effect left to run, whatever settled promises added meanwhile. Work that React
 *   scheduled before the step is not `act`'s to follow, so mount and rerender through here too.
 *   `act` also takes React's turns itself: a test of when React gets its turn cannot use it.
 * - A delay: `driveClock` fakes only the timers and `Date`, so a product delay passes when the test
 *   says so, by its name. `setImmediate` and microtasks stay real: `act` and Ink run on them.
 * - A key: Ink hands a chunk to the handlers as it is read, except a lone Esc. `press` passes the
 *   time Ink holds that one, so a key it returns from has reached every handler. That is what lets
 *   a test assert that a key did nothing.
 */
import { act, type ReactElement } from 'react';
import { render } from 'ink-testing-library';
import { onTestFinished, vi } from 'vitest';

type TInkView = ReturnType<typeof render>;

const ESCAPE = '\u001b';

/**
 * How long Ink keeps a lone Esc, which may still be the start of a sequence, before delivering it.
 * Another byte within that time joins it, and neither key is delivered. Ink does not export it.
 */
export const INK_ESCAPE_HOLD_MS = 20;

/** Puts timers and `Date` in the test's hands until it ends. Call it in the test or a `beforeEach`. */
export function driveClock(): void {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    now: Date.UTC(2026, 0, 1),
  });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

/** Takes a step (a rerender, a promise the test settles) and resolves once React is done with it. */
export async function settle(step: () => unknown): Promise<void> {
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => {
      await step();
    });
  } finally {
    environment.IS_REACT_ACT_ENVIRONMENT = false;
  }
}

/** Renders `tree`, with its effects run; the test's end unmounts it. */
export async function mount(tree: ReactElement): Promise<TInkView> {
  let view: TInkView | undefined;
  await settle(() => {
    view = render(tree);
  });
  const mounted = view!;
  onTestFinished(() => {
    mounted.unmount();
  });
  return mounted;
}

/** Lets `ms` of the driven clock pass. What a render inside that time schedules starts after it. */
export async function passTime(ms: number): Promise<void> {
  await settle(() => vi.advanceTimersByTimeAsync(ms));
}

/** Writes `keys` as one read of the terminal. Resolves once they were handled and rendered. */
export async function press(
  stdin: { readonly write: (keys: string) => void },
  keys: string,
): Promise<void> {
  await settle(() => {
    stdin.write(keys);
  });
  if (keys === ESCAPE) await passTime(INK_ESCAPE_HOLD_MS);
}
