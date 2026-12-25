import { subscribe, unsubscribe } from 'node:diagnostics_channel';

import type { ChildProcess } from 'node:child_process';

export interface IFollowedChildren {
  /** Settles once every process started since has closed, one started meanwhile included. */
  ended(): Promise<void>;
  /** Ends what still runs, and settles once it has. */
  end(): Promise<void>;
}

/**
 * Follows every process this process starts from now on, whoever starts it: a hook nobody awaits, or
 * the worker of a published package whose `spawn` no mock reaches. Node announces each of them.
 */
export function followChildren(): IFollowedChildren {
  const running = new Map<ChildProcess, Promise<void>>();
  const follow = (message: unknown): void => {
    const { process: child } = message as { process: ChildProcess };
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    running.set(child, closed);
    void closed.then(() => running.delete(child));
  };
  const ended = async (): Promise<void> => {
    while (running.size > 0) await Promise.all(running.values());
  };
  subscribe('child_process', follow);
  return {
    ended,
    end: async () => {
      unsubscribe('child_process', follow);
      for (const child of running.keys()) child.kill('SIGKILL');
      await ended();
    },
  };
}
