/** What the tests share that start a supervised runtime as a process of its own. */
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { listSupervisedRuntimes, stopSupervisedSession } from '@robota-sdk/agent-local-host';

import { createTestBinaryEnvironment } from './product-runtime.js';

import type { ChildProcess } from 'node:child_process';

import type { TConfigEnvironment } from '@robota-sdk/product-config';

/**
 * The whole environment of a process a test starts, with its home and its temporary files in the
 * test's scratch directory. A process started without them falls back to the home of the account and
 * to the temporary directory every other process shares.
 */
export function createChildEnvironment(
  scratch: string,
  overrides: TConfigEnvironment = {},
): Record<string, string> {
  const home = join(scratch, 'home');
  const temporary = join(scratch, 'tmp');
  mkdirSync(home, { recursive: true });
  mkdirSync(temporary, { recursive: true });
  return createTestBinaryEnvironment(home, {
    TMPDIR: temporary,
    TMP: temporary,
    TEMP: temporary,
    ...overrides,
  });
}

/** Kills a process the test started, if it still runs, and waits until it is gone. */
export async function endChild(child: ChildProcess | undefined): Promise<void> {
  if (child?.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

/** Stops a runtime and waits until it is gone, however long it takes: `deadline` is the test's own. */
export async function stopRuntime(id: string, root: string, deadline: AbortSignal): Promise<void> {
  await stopSupervisedSession(id, root, undefined, {
    deadline,
    clock: {
      now: () => 0,
      pause: (ms) => {
        deadline.throwIfAborted();
        // Nothing announces the exit of a process that is not this one's child, so the wait looks again.
        return new Promise((resolve) => setTimeout(resolve, ms));
      },
    },
  });
}

/**
 * Stops every runtime registered in `root`. A runtime that another process started is no child of the test,
 * and a test that failed early has not learned its id: its registration is what tells of it.
 */
export async function stopRegisteredRuntimes(root: string): Promise<void> {
  for (const { id, liveness } of await listSupervisedRuntimes(root, { cleanup: true })) {
    if (liveness === 'alive') await stopSupervisedSession(id, root, undefined, { cleanup: true });
  }
}
