/** What the tests share that start a supervised runtime as a process of its own. */
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  listRegisteredCandidates,
  stopStartedSupervisedSession,
  stopSupervisedSession,
} from '@robota-sdk/agent-local-host';
import { createSupervisedTestRoot } from '@robota-sdk/agent-local-host/testing';
import { onTestFinished } from 'vitest';

import { createTestBinaryEnvironment } from './product-runtime.js';

import type { ChildProcess } from 'node:child_process';

import type { ISupervisedTestRoot } from '@robota-sdk/agent-local-host/testing';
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
 * Stops every runtime registered in `root` and waits until each is gone. A runtime that another process
 * started is no child of the test, and a test that failed early has not learned its id: its registration is
 * what tells of it. One that is already ending answers no stop, so its exit decides, and one that stays holds
 * up no other. `deadline` is the test's own.
 */
export async function stopRegisteredRuntimes(root: string, deadline?: AbortSignal): Promise<void> {
  const alive = async () =>
    (await listRegisteredCandidates(root)).filter(({ liveness }) => liveness === 'alive');
  const runtimes = await alive();
  const stops = await Promise.allSettled(
    runtimes.map(async ({ id, generation }) => {
      if (generation === undefined) throw new Error(`Runtime ${id} registered no generation.`);
      await stopStartedSupervisedSession(id, root, generation, { deadline, cleanup: true });
    }),
  );
  const refusals = stops.flatMap((stop, index) =>
    stop.status === 'rejected' ? [{ id: runtimes[index]!.id, reason: stop.reason as unknown }] : [],
  );
  if (refusals.length === 0) return;
  // One that left before it could be asked is no failure.
  const stayed = new Set((await alive()).map(({ id }) => id));
  const reasons = refusals.filter(({ id }) => stayed.has(id)).map(({ reason }) => reason);
  if (reasons.length > 0) throw new AggregateError(reasons, 'A runtime of the test did not end.');
}

/** A root for the supervised runtimes of one test: the runner stops those registered in it, then removes it. */
export function openSupervisedTestRoot(deadline: AbortSignal): Omit<ISupervisedTestRoot, 'remove'> {
  const { scratch, root, remove } = createSupervisedTestRoot();
  onTestFinished(async () => {
    try {
      await stopRegisteredRuntimes(root, deadline);
    } finally {
      remove();
    }
  });
  return { scratch, root };
}
