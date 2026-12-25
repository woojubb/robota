import { createInventoryRuntime as createTestProductRuntime } from './product-runtime.js';
import { type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createFrameLog } from '../../__tests__/helpers/frame-log.js';
import { createChildEnvironment, endChild } from '../../__tests__/helpers/real-runtime.js';
import { noStartDeadline } from '../../__tests__/helpers/start-deadline.js';
import { launchSupervisedSession } from '../supervised-session-launch.js';

const fixture = fileURLToPath(new URL('./fixtures/supervised-serve-fixture.ts', import.meta.url));

/** Launch the fixture runtime, attach to it in `mode` over its control socket, and run `body`. */
async function withAttachedRuntime(
  prefix: string,
  env: Record<string, string>,
  mode: 'drive' | 'observe',
  body: (context: {
    readonly id: string;
    readonly root: string;
    readonly generation: string;
    readonly reply: (
      read: (lines: Record<string, unknown>[]) => Record<string, unknown> | undefined,
    ) => Promise<Record<string, unknown>>;
    readonly send: (frame: Record<string, unknown>) => void;
    readonly closed: Promise<void>;
    readonly childExited: () => Promise<unknown>;
    readonly stopped: () => void;
  }) => Promise<void>,
): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), prefix));
  const root = join(scratch, 'supervised');
  let id: string | undefined;
  let child: ChildProcess | undefined;
  let exited: Promise<unknown> | undefined;
  // Not a `finally`: a case whose awaited reply never comes is still waiting when the test limit ends it.
  onTestFinished(async () => {
    if (id) {
      try { await stopSupervisedSession(id, root); } catch { /* already stopped */ }
    }
    await endChild(child);
    rmSync(scratch, { recursive: true, force: true });
  });
  ({ id } = await launchSupervisedSession(process.cwd(), { productRuntime: createTestProductRuntime(),
    deadline: noStartDeadline(),
    entrypoint: fixture,
    execArgs: ['--import', 'tsx', '--conditions=product-source'],
    env: createChildEnvironment(scratch, { PRODUCT_TEST_SUPERVISED_ROOT: root, ...env }),
    onSpawn: (spawned) => { child = spawned; exited = once(spawned, 'exit'); },
  }));
  const generation = String((JSON.parse(readFileSync(join(root, id, 'state.json'), 'utf8')) as {
    generation?: unknown;
  }).generation);
  const socket = createConnection(join(root, readdirSync(root).find((name) => name.endsWith('.sock'))!));
  const connected = once(socket, 'connect');
  socket.on('error', () => undefined);
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  await connected;
  socket.setEncoding('utf8');
  const log = createFrameLog<Record<string, unknown>>(
    closed.then(() => { throw new Error('The runtime closed the connection.'); }),
  );
  let buffered = '';
  socket.on('data', (chunk: string) => {
    buffered += chunk;
    let end = buffered.indexOf('\n');
    while (end !== -1) {
      log.record(JSON.parse(buffered.slice(0, end)) as Record<string, unknown>);
      buffered = buffered.slice(end + 1);
      end = buffered.indexOf('\n');
    }
  });
  const send = (frame: Record<string, unknown>): void => { socket.write(`${JSON.stringify(frame)}\n`); };
  send({ command: 'attach', id, generation, mode, protocol: 1 });
  const reply = (
    read: (lines: Record<string, unknown>[]) => Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown>> => log.until(() => read(log.frames));
  await reply((lines) => lines[0]);
  const attachedId = id;
  try {
    await body({
      id: attachedId, root, generation, reply, send, closed, childExited: () => exited!,
      stopped: () => { id = undefined; },
    });
  } finally {
    socket.destroy();
  }
}

describe('attach to a detached supervised runtime', () => {
  it('streams the session protocol over the control socket and ends when the session stops', async () => {
    await withAttachedRuntime('rs-atp-', {}, 'observe', async ({ id, root, generation, reply, send, closed, childExited, stopped }) => {
      expect(await reply((lines) => lines[0])).toEqual({ id, status: 'attached', driverId: 'attach:1', generation });
      send({ type: 'get-executing' });
      expect(await reply((lines) => lines.find((line) => line['type'] === 'executing')))
        .toEqual({ type: 'executing', executing: false });

      await stopSupervisedSession(id, root);
      await closed;
      stopped();
      await childExited();
    });
  }, 60_000);

  it('lists the sessions the runtime serves to an attached terminal, as it does to its WebSocket clients', async () => {
    const sessions = mkdtempSync(join(tmpdir(), 'rs-atp-sessions-'));
    // Registered before the runtime's own end, so it runs after it.
    onTestFinished(() => rmSync(sessions, { recursive: true, force: true }));
    await withAttachedRuntime('rs-atl-', { PRODUCT_TEST_SESSIONS_DIR: sessions }, 'drive', async ({ reply, send }) => {
      expect(await reply((lines) => lines[0])).toMatchObject({ status: 'attached' });
      send({ type: 'list-sessions', requestId: 'r1' });
      expect(await reply((lines) => lines.find((line) => line['requestId'] === 'r1')))
        .toMatchObject({ type: 'sessions', requestId: 'r1', listing: { currentSessionId: expect.any(String) } });
    });
  }, 60_000);
});
