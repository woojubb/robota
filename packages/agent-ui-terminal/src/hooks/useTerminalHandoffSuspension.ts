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
  /** The last suspension this render knows of, counted so that a commit answers only those it holds. */
  const [state, setState] = useState({ suspended: false, request: 0 });
  const lastRequest = useRef(0);
  const waiting = useRef<{ request: number; resolve: () => void }[]>([]);

  const settle = useRef((upTo: number): void => {
    waiting.current = waiting.current.filter(({ request, resolve }) => {
      if (request <= upTo) resolve();
      return request > upTo;
    });
  }).current;

  useEffect(() => {
    // The input hooks below the App cleaned up earlier in this commit, and Ink drops raw mode in a
    // microtask they queued: one queued after it finds the terminal free.
    queueMicrotask(() => settle(state.request));
  }, [state, settle]);

  // An App that goes away has released the terminal too.
  useEffect(() => () => settle(Infinity), [settle]);

  useEffect(() => {
    if (!controller) return;
    return controller.registerSuspendHooks({
      suspend: () =>
        new Promise<void>((resolve) => {
          const request = (lastRequest.current += 1);
          waiting.current.push({ request, resolve });
          setState({ suspended: true, request });
        }),
      resume: () => setState(({ request }) => ({ suspended: false, request })),
    });
  }, [controller]);
  return state.suspended;
}
