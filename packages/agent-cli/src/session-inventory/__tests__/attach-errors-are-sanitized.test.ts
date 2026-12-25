/**
 * What the attach commands and the session view print of an error holds no control sequence of
 * outside text the error quotes. The runtime at the other end is a double; the interface that fails
 * while it renders is the real one.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  muteStdout,
  OUTSIDE,
  OUTSIDE_SHOWN,
  renderFailingInterface,
} from '../../__tests__/helpers/failing-interface.js';
import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';

import type { IOwnerHandover } from '@robota-sdk/agent-keyring';
import type { ISupervisedAttachConnection } from '../supervised-attach-client.js';
import type { ISupervisedSessionRow } from '../supervised-session-control.js';

const ROW: ISupervisedSessionRow = {
  id: '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4',
  generation: 'Gq3vK8mP2xR9tY5wZ1aB4c',
  liveness: 'alive',
  control: 'available',
  activity: 'idle',
  cwd: process.cwd(),
};

const connect = vi.hoisted(() => vi.fn());
vi.mock('../secure-attach-client.js', () => ({ openSecureAttach: connect }));
vi.mock('../../startup/workspace-root-broker-composition.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureWorkspaceRootBroker: async () => 'broker',
}));
vi.mock('@robota-sdk/agent-local-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  proveWorkspaceDaemon: async () => ROW,
}));
vi.mock('../supervised-session-control.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listSupervisedSessions: async () => [ROW],
}));

import { runDaemonAttachCommand } from '../daemon-attach-command.js';
import { runConfirmedAttach, runSessionAttachCommand } from '../session-attach-command.js';
import { runSessionViewCommand } from '../session-view-command.js';

const fails = (): Promise<never> => Promise.reject(new Error(`Refused: ${OUTSIDE}`));
const PRINTED = `Refused: ${OUTSIDE_SHOWN}\n`;
const render = (): Promise<'user' | 'closed'> =>
  renderFailingInterface(new Error(`Refused: ${OUTSIDE}`));

const plain = createTestProductRuntime();
const secure = { ...plain, conversationMode: 'secure' as const };
const owner = {
  isTTY: true,
  root: '/tmp/supervised',
  openSecureOwner: async () => ({ dispose: () => {} }) as unknown as IOwnerHandover,
};

let stderr: string[];
beforeEach(() => {
  stderr = [];
  muteStdout();
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  connect.mockReset().mockImplementation(async () => connection());
});
afterEach(() => vi.restoreAllMocks());

function connection(detach: () => Promise<void> = async () => {}): ISupervisedAttachConnection {
  const quiet = { send: () => {}, subscribe: () => () => {}, onClose: () => () => {} };
  return { ...quiet, driverId: 'driver', detach };
}

describe('an attach that fails', () => {
  const attach = {
    id: ROW.id,
    generation: ROW.generation!,
    mode: 'observe',
    root: owner.root,
    render: async () => 'user' as const,
    messages: { detached: 'Detached', closed: 'Closed' },
  } as const;

  it('prints why the runtime refused the connection', async () => {
    expect(await runConfirmedAttach({ ...attach, open: fails })).toBe(1);
    expect(stderr).toEqual([PRINTED]);
  });

  it('prints why the runtime did not confirm the detach', async () => {
    expect(await runConfirmedAttach({ ...attach, open: async () => connection(fails) })).toBe(1);
    expect(stderr).toEqual([PRINTED]);
  });

  it('prints why the interface of `session attach` ended', async () => {
    const options = { ...owner, productRuntime: secure, render };
    expect(await runSessionAttachCommand([ROW.id], options)).toBe(1);
    expect(connect).toHaveBeenCalledOnce();
    expect(stderr).toEqual([PRINTED]);
  });

  it('prints why the interface of `--attach` ended', async () => {
    const options = { ...owner, productRuntime: secure, cwd: process.cwd(), render };
    expect(await runDaemonAttachCommand(['--attach'], options)).toBe(1);
    expect(connect).toHaveBeenCalledOnce();
    expect(stderr).toEqual([PRINTED]);
  });

  it('prints the folder in which `--attach` found no daemon', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'attach-errors-')));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    // In the 8-bit spelling, which every platform takes in a name.
    const cwd = join(root, 'pla\u009b31min');
    mkdirSync(cwd);
    const options = { ...owner, productRuntime: plain, cwd, render, list: async () => [] };
    expect(await runDaemonAttachCommand(['--attach'], options)).toBe(1);
    expect(stderr.join('')).toMatch(/^No daemon is running in .*plain\. Start one with: /u);
  });

  it('prints why `--attach` found no daemon', async () => {
    const options = { ...owner, productRuntime: plain, cwd: process.cwd(), render, list: fails };
    expect(await runDaemonAttachCommand(['--attach'], options)).toBe(1);
    expect(stderr).toEqual([PRINTED]);
  });
});

describe('the session view goes on after a request that fails', () => {
  const at = { id: ROW.id, generation: ROW.generation! };

  it.each([
    [
      'the interface of an attached session ended',
      { kind: 'attach', ...at, mode: 'drive', groupByDirectory: false } as const,
      { renderAttached: render },
    ],
    ['a session did not start', { kind: 'start' } as const, { start: fails }],
    [
      'a pull request did not open',
      { kind: 'open-pr', ...at } as const,
      { openSecureOwner: fails },
    ],
  ])('and prints why %s', async (_what, request, options) => {
    const view = vi.fn().mockResolvedValueOnce(request).mockResolvedValueOnce({ kind: 'closed' });
    const command = { ...owner, productRuntime: secure, settings: {}, env: {}, render: view };
    expect(await runSessionViewCommand([], { ...command, ...options })).toBe(0);
    expect(view).toHaveBeenCalledTimes(2);
    expect(stderr).toEqual([PRINTED]);
  });
});
