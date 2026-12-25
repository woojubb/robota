/**
 * React glue for the terminal-handoff controller.
 *
 * Registers the App's suspend/resume into the controller. On suspend the App renders nothing (see
 * App.tsx) so Ink unmounts its input hooks and releases raw mode, handing the real terminal to the
 * child process; on resume the App re-renders.
 */
import { useEffect, useRef, useState } from 'react';

import type { TerminalHandoffController } from '../terminal-handoff-controller.js';

export function useTerminalHandoffSuspension(
  controller: Pick<TerminalHandoffController, 'registerSuspendHooks'> | undefined,
): boolean {
  const [suspended, setSuspended] = useState(false);
  /** Whether the empty render has committed, and who waits for it. */
  const release = useRef({ done: false, waiting: [] as (() => void)[] });

  useEffect(() => {
    const { current } = release;
    current.done = suspended;
    // The input hooks below the App cleaned up earlier in this commit, and Ink drops raw mode in a
    // microtask they queued: one queued after it finds the terminal free.
    if (suspended) queueMicrotask(() => settle(current.waiting));
  }, [suspended]);

  // An App that goes away has released the terminal too.
  useEffect(() => () => settle(release.current.waiting), []);

  useEffect(() => {
    if (!controller) return;
    return controller.registerSuspendHooks({
      suspend: () =>
        new Promise<void>((resolve) => {
          if (release.current.done) return resolve();
          release.current.waiting.push(resolve);
          setSuspended(true);
        }),
      resume: () => setSuspended(false),
    });
  }, [controller]);
  return suspended;
}

function settle(waiting: (() => void)[]): void {
  for (const resolve of waiting.splice(0)) resolve();
}
