import { createRestrictedWorkspaceProjectAccess } from '@robota-sdk/agent-framework';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const stop = vi.hoisted(() => vi.fn());
vi.mock('@robota-sdk/agent-local-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-local-host')>()),
  stopSupervisedSession: stop,
}));

import { runPreparsedCliCommand } from '../../startup/preparsed-command-routing.js';
import { resolveSupervisedDirectory } from '../supervised-session-control.js';
import { createInventoryRuntime } from './product-runtime.js';

const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
let exitCode: typeof process.exitCode;

beforeEach(() => {
  exitCode = process.exitCode;
  process.exitCode = undefined;
  stop.mockReset();
});
afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
});

/** `session stop <id>` as the person types it. */
async function runStop() {
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const productRuntime = createInventoryRuntime();
  const cwd = process.cwd();
  const handled = await runPreparsedCliCommand(
    {
      productRuntime,
      providerDefinitions: [],
      projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', cwd),
    },
    ['node', 'test-product', 'session', 'stop', ID],
    cwd,
  );
  const said = (stream: typeof stdout): string =>
    stream.mock.calls.map(([text]) => String(text)).join('');
  return {
    handled,
    root: resolveSupervisedDirectory(productRuntime),
    stdout: said(stdout),
    stderr: said(stderr),
  };
}

it('stops the session of this user and says so only once it has ended', async () => {
  let saidBeforeTheEnd: unknown;
  stop.mockImplementation(async () => {
    // A route that does not wait for the end has spoken by the next turn of the loop.
    await new Promise<void>((resolve) => setImmediate(resolve));
    saidBeforeTheEnd = vi.mocked(process.stdout.write).mock.calls.length;
  });
  const { handled, root, stdout, stderr } = await runStop();
  expect(handled).toBe(true);
  expect(stop).toHaveBeenCalledExactlyOnceWith(ID, root);
  expect(saidBeforeTheEnd).toBe(0);
  expect(stdout).toBe(`Stopped supervised session ${ID}.\n`);
  expect(stderr).toBe('');
  expect(process.exitCode).toBeUndefined();
});

it('reports a session that did not end, with exit code 1', async () => {
  stop.mockRejectedValue(new Error('Supervised session did not finish shutdown.'));
  const { stdout, stderr } = await runStop();
  expect(stdout).toBe('');
  expect(stderr).toBe('Supervised session did not finish shutdown.\n');
  expect(process.exitCode).toBe(1);
});
