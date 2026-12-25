// @runs-on win32 (and Linux): Windows keeps an ended process for whoever holds a handle to it.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { readRegisteredProcessStartTime } from '../supervised-control-carrier.js';
import { awaitRuntimeExit } from '../supervised-control-client.js';
import { steppedClock } from './helpers/stepped-clock.js';

/**
 * A runtime that ends itself closes its control before it answers a stop request, and its
 * registration can be gone while the process is still shutting down. Waiting for the exit is what
 * a launch that failed relies on to leave nothing behind, so it must follow the process, not the
 * registration.
 */
it('does not return while the registered process is alive, even with the registration removed', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'await-exit-')));
  rmSync(directory, { recursive: true, force: true });
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  const pid = child.pid!;
  const exited = once(child, 'exit');
  try {
    const record = { pid, startedAt: readRegisteredProcessStartTime(pid) ?? 'unread' };
    const clock = steppedClock(
      () => undefined,
      async () => {
        child.stdin!.end();
        await exited;
      },
    );
    await awaitRuntimeExit(directory, record, { clock });
    // Both looks at the live process went on waiting; only the look after its exit returned.
    expect(clock.pauses).toBe(2);
  } finally {
    child.kill('SIGKILL');
  }
});

it('gives up on a runtime that does not leave within its wait', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'await-exit-')));
  try {
    let time = 0;
    const record = {
      pid: process.pid,
      startedAt: readRegisteredProcessStartTime(process.pid) ?? 'unread',
    };
    await expect(
      awaitRuntimeExit(directory, record, {
        clock: {
          now: () => time,
          pause: async () => {
            time += 5_000;
          },
        },
      }),
    ).rejects.toThrow(/did not finish shutdown/);
    expect(time).toBe(15_000);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('waits for a runtime until the deadline of its caller, however long that is', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'await-exit-')));
  try {
    let time = 0;
    const deadline = new AbortController();
    const record = {
      pid: process.pid,
      startedAt: readRegisteredProcessStartTime(process.pid) ?? 'unread',
    };
    await expect(
      awaitRuntimeExit(directory, record, {
        deadline: deadline.signal,
        clock: {
          now: () => time,
          pause: async () => {
            time += 60_000;
            if (time === 180_000) deadline.abort();
          },
        },
      }),
    ).rejects.toThrow(/did not finish shutdown/);
    expect(time).toBe(180_000);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([
  ['its own fifteen seconds when the deadline passes before', 5_000, 15_000],
  ['until the deadline when that is later', 180_000, 180_000],
])('gives a runtime that has to leave as a cleanup %s', async (_name, passesAt, givesUpAt) => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'await-exit-')));
  try {
    let time = 0;
    const deadline = new AbortController();
    const record = {
      pid: process.pid,
      startedAt: readRegisteredProcessStartTime(process.pid) ?? 'unread',
    };
    await expect(
      awaitRuntimeExit(directory, record, {
        deadline: deadline.signal,
        cleanup: true,
        clock: {
          now: () => time,
          pause: async () => {
            time += 5_000;
            if (time === passesAt) deadline.abort();
          },
        },
      }),
    ).rejects.toThrow(/did not finish shutdown/);
    expect(time).toBe(givesUpAt);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
