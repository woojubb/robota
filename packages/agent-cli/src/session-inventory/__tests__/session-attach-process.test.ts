import { createInventoryRuntime as createTestProductRuntime } from './product-runtime.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { describe, expect, it, vi } from 'vitest';

import { createFrameLog } from '../../__tests__/helpers/frame-log.js';

import { createChildEnvironment } from '../../__tests__/helpers/real-runtime.js';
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
  it('submits, detaches without stopping it, and re-attaches to the same conversation', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'rs-cp-'));
    const root = join(scratch, 'supervised');
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    let id: string | undefined;
    try {
      ({ id } = await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
        deadline: noStartDeadline(),
        entrypoint: fixture,
        execArgs: ['--import', 'tsx', '--conditions=product-source'],
        env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root }),
      }));
      const first: ISessionAttachCommandOptions['render'] = async ({ connection, driverId }) => {
        expect(driverId).toBe('attach:1');
        const log = received(connection);
        connection.send({ type: 'submit', prompt: 'hello from the attached terminal' });
        // The fixture's model always fails, so the turn ends with an error rather than a reply.
        await log.until(() => log.frames.find((frame) => frame.type === 'complete' || frame.type === 'error'));
        return 'user';
      };
      expect(await runSessionAttachCommand([id], { productRuntime: createTestProductRuntime(),
        isTTY: true, root, confirm: async () => true, render: first,
      })).toBe(0);
      expect(await listSupervisedSessions(root)).toEqual([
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
      expect(await runSessionAttachCommand([id, '--observe'], { productRuntime: createTestProductRuntime(),
        isTTY: true, root, confirm: async () => true, render: again,
      })).toBe(0);
      await stopSupervisedSession(id, root);
      id = undefined;
    } finally {
      out.mockRestore();
      if (id) {
        try { await stopSupervisedSession(id, root); } catch { /* already stopped */ }
      }
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 60_000);
});
