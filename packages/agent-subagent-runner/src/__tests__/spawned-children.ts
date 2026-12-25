/**
 * The real children a test starts and the directories they write in. Each child is followed from its
 * spawn to its end, so a directory is removed only once nothing can still write to it.
 *
 * The tests' mocks of `node:child_process` load this module, so it must not load that one itself.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ChildProcess } from 'node:child_process';
import type { TestContext } from 'vitest';

const ends = new Map<ChildProcess, Promise<unknown>>();
const directories: string[] = [];

/**
 * Settles once `child` has exited, disconnected and closed its streams, or never started. A child the
 * test itself disconnects never reports `close`, so a test ends its children another way.
 */
function followToEnd(child: ChildProcess): Promise<unknown> {
  const reported = (event: 'exit' | 'disconnect' | 'close'): Promise<void> =>
    new Promise((resolve) => {
      child.once(event, () => resolve());
    });
  const neverStarted = new Promise<void>((resolve) => {
    child.once('error', () => {
      if (child.pid === undefined) resolve();
    });
  });
  const ended = Promise.all([
    reported('exit'),
    reported('close'),
    ...(child.connected ? [reported('disconnect')] : []),
  ]);
  return Promise.race([ended, neverStarted]);
}

/** Follows `child`, which was spawned in this turn, and returns it. */
export function trackSpawned(child: ChildProcess): ChildProcess {
  ends.set(child, followToEnd(child));
  return child;
}

/** The children this test started, in order. */
export function spawnedChildren(): readonly ChildProcess[] {
  return [...ends.keys()];
}

/** Settles once every child this test started is gone. */
export async function spawnedChildrenGone(): Promise<void> {
  await Promise.all(ends.values());
}

/** A fresh directory, removed by {@link removeAfterChildren}. */
export function temporaryDirectory(prefix: string): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  directories.push(directory);
  return directory;
}

/**
 * For `afterEach`: waits for this test's children to end and removes its directories. The wait has no
 * bound of its own, so a child that outlives its test is reported by the hook's.
 */
export async function removeAfterChildren(context?: Pick<TestContext, 'task'>): Promise<void> {
  // A failed test may have left a child waiting for a step that never comes.
  if (context?.task.result?.state === 'fail') {
    for (const child of ends.keys()) child.kill('SIGKILL');
  }
  const gone = spawnedChildrenGone();
  ends.clear();
  const removable = directories.splice(0);
  await gone;
  for (const directory of removable) rmSync(directory, { recursive: true, force: true });
}
