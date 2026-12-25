import { createInventoryRuntime as createTestProductRuntime } from './product-runtime.js';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { createSupervisedTestRoot } from '@robota-sdk/agent-local-host/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createFrameLog } from '../../__tests__/helpers/frame-log.js';

import { createChildEnvironment, endChild } from '../../__tests__/helpers/real-runtime.js';
import { noStartDeadline } from '../../__tests__/helpers/start-deadline.js';
import { runSessionAttachCommand, type ISessionAttachCommandOptions } from '../session-attach-command.js';
import { listSupervisedSessions } from '../supervised-session-control.js';
import { launchSupervisedSession } from '../supervised-session-launch.js';

import type { TServerMessage } from '@robota-sdk/agent-transport';

/** The frames an attached terminal receives; a wait also ends when the runtime closes the link. */
function received(connection: Parameters<NonNullable<ISessionAttachCommandOptions['render']>>[0]['connection']) {
  const closed = new Promise<never>((_resolve, reject) => {
    connection.onClose(() => reject(new Error('The runtime closed the connection.')));
  });
  const log = createFrameLog<TServerMessage>(closed);
  connection.subscribe((frame) => log.record(frame));
  return log;
}

const fixture = fileURLToPath(new URL('./fixtures/supervised-serve-fixture.ts', import.meta.url));

describe('attach to a detached supervised runtime from the CLI command', () => {
  it('submits, detaches without stopping it, and re-attaches to the same conversation', async ({ signal: deadline }) => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    /** What the command came to: the exit code, and why when it is not 0. */
    const attach = async (...run: Parameters<typeof runSessionAttachCommand>) =>
      ({ code: await runSessionAttachCommand(...run), said: err.mock.calls.map(([text]) => String(text)).join('') });
    let id: string | undefined;
    let child: ChildProcess | undefined;
    // Not a `finally`: a case whose awaited frame never comes is still waiting when the test limit ends it.
    onTestFinished(async () => {
      out.mockRestore();
      err.mockRestore();
      if (id) {
        try { await stopSupervisedSession(id, root); } catch { /* already stopped */ }
      }
      await endChild(child);
      remove();
    });
    ({ id } = await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
      deadline: noStartDeadline(),
      entrypoint: fixture,
      execArgs: ['--import', 'tsx', '--conditions=product-source'],
      env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root }),
      onSpawn: (spawned) => { child = spawned; },
    }));
    const first: ISessionAttachCommandOptions['render'] = async ({ connection, driverId }) => {
      expect(driverId).toBe('attach:1');
      const log = received(connection);
      connection.send({ type: 'submit', prompt: 'hello from the attached terminal' });
      // The fixture's model always fails, so the turn ends with an error rather than a reply.
      await log.until(() => log.frames.find((frame) => frame.type === 'complete' || frame.type === 'error'));
      return 'user';
    };
    expect(await attach([id], { productRuntime: createTestProductRuntime(),
      isTTY: true, root, deadline, confirm: async () => true, render: first,
    })).toEqual({ code: 0, said: '' });
    expect(await listSupervisedSessions(root, undefined, { deadline })).toEqual([
      expect.objectContaining({ id, liveness: 'alive', control: 'available' }),
    ]);

    const again: ISessionAttachCommandOptions['render'] = async ({ connection, driverId, mode }) => {
      expect(mode).toBe('observe');
      expect(driverId).toBe('attach:2');
      const log = received(connection);
      connection.send({ type: 'get-messages' });
      const snapshot = await log.until(() => log.frames.find((frame) => frame.type === 'messages'));
      expect(JSON.stringify(snapshot)).toContain('hello from the attached terminal');
      return 'user';
    };
    expect(await attach([id, '--observe'], { productRuntime: createTestProductRuntime(),
      isTTY: true, root, deadline, confirm: async () => true, render: again,
    })).toEqual({ code: 0, said: '' });
    await stopSupervisedSession(id, root, undefined, { deadline });
    id = undefined;
  });
});
