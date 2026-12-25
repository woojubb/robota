/**
 * The one place that follows a child process to its end, and lets go there of what the parent holds
 * for it.
 *
 * A child is gone once it has both exited and disconnected: `exit` is not ordered against the IPC
 * channel, which delivers every message it holds before it reports `disconnect`. A child that never
 * started emits `error` without a pid and may emit neither of the two.
 */

import type { ChildProcess } from 'node:child_process';

export interface IChildEnd {
  /** Calls `letGo` once the child is gone; at once when it already is. */
  readonly whenGone: (letGo: () => void) => void;
  /** Settles once the child is gone and every `letGo` has run. Never rejects. */
  readonly released: Promise<void>;
}

/** Follows `child`, from the turn that spawned it: an end reported earlier would not be seen. */
export function followChildEnd(child: ChildProcess): IChildEnd {
  const held: (() => void)[] = [];
  let exited = false;
  let disconnected = !child.connected;
  let gone = false;
  let settleReleased: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    settleReleased = resolve;
  });
  // One that throws still lets the rest go; its error leaves through the child's event.
  const letGoAll = (): void => {
    const letGo = held.shift();
    if (letGo === undefined) {
      settleReleased();
      return;
    }
    try {
      letGo();
    } finally {
      letGoAll();
    }
  };
  const settle = (): void => {
    if (gone || !exited || !disconnected) return;
    gone = true;
    letGoAll();
  };
  child.once('exit', () => {
    exited = true;
    settle();
  });
  child.once('disconnect', () => {
    disconnected = true;
    settle();
  });
  // A running child can emit `error` too, for a signal or a message that failed; it is not gone.
  child.once('error', () => {
    if (child.pid !== undefined) return;
    exited = true;
    disconnected = true;
    settle();
  });
  return {
    whenGone: (letGo) => {
      if (gone) letGo();
      else held.push(letGo);
    },
    released,
  };
}
