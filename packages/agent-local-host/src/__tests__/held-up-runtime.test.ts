// @runs-on win32 (and Linux): a runtime offers its next client a pipe there and a socket elsewhere.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { connectControlSocket, ensurePrivateDirectory, sessionDirectory } from '../supervised-control-carrier.js';
import { openSupervisedAttachSocket, requestSupervisedControl } from '../supervised-control-client.js';
import { SupervisedControlTimeoutError } from '../supervised-control-timeout.js';
import { createSupervisedTestRoot, type ISupervisedTestRoot } from '../testing-supervised-root.js';
import { FIXTURE_GENERATION as GENERATION } from '../testing/control-endpoint.js';

import type { IStepDeadline } from '../within-deadline.js';

const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const fixture = fileURLToPath(new URL('./fixtures/held-up-runtime.mjs', import.meta.url));

let directory: ISupervisedTestRoot;
let runtime: ChildProcess;

/** Lets the runtime's process go on. */
const goOn = (): void => { runtime.stdin!.write('.'); };

beforeEach(async () => {
  directory = createSupervisedTestRoot();
  ensurePrivateDirectory(directory.root);
  runtime = spawn(process.execPath, ['--import', tsx, fixture, directory.root, ID], {
    stdio: ['pipe', 'ignore', 'inherit', 'ipc'],
  });
  const left = once(runtime, 'exit').then(([code]) => { throw new Error(`The runtime left with ${code}.`); });
  await Promise.race([once(runtime, 'message'), left]);
  left.catch(() => undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  if (runtime.exitCode === null && runtime.signalCode === null) {
    const exited = once(runtime, 'exit');
    runtime.kill('SIGKILL');
    await exited;
  }
  directory.remove();
});

describe('a runtime whose process is held up', () => {
  it.each<[string, (limit: IStepDeadline) => Promise<object>, object]>([
    [
      'a request',
      (limit) => requestSupervisedControl(sessionDirectory(directory.root, ID), ID, GENERATION, 'status', limit),
      { status: 'running' },
    ],
    [
      'an attach',
      async (limit) => {
        const { socket, driverId } = await openSupervisedAttachSocket(ID, 'observe', directory.root, GENERATION, limit);
        socket.destroy();
        return { driverId };
      },
      { driverId: 'attach:1' },
    ],
  ])('is waited for by %s until the deadline of its caller, and for a time of its own without one', async (_name, ask, answer) => {
    // The pipe a runtime has ready goes to its first client, and one that is held up offers no other.
    const first = await connectControlSocket(sessionDirectory(directory.root, ID), ID);
    first.on('error', () => undefined);
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      // The patient one asks first, so with one limit for both it would also be the first to give up.
      const patient = ask({ deadline: new AbortController().signal });
      let ended = false;
      const hurried = ask({}).catch((error: unknown) => error).finally(() => { ended = true; });
      while (!ended) await vi.advanceTimersByTimeAsync(2_000);
      expect(await Promise.race([patient, hurried])).toBeInstanceOf(SupervisedControlTimeoutError);
      goOn();
      expect(await patient).toMatchObject(answer);
    } finally {
      first.destroy();
    }
  });
});
