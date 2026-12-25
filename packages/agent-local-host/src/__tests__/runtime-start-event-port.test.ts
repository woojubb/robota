import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeRuntimeChild, onlySpawnCall } from './helpers/fake-runtime-child.js';

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: spawnMock,
}));

import { startPlainRuntime, type IStartedRuntime } from '../runtime-process-launch.js';

const REFUSED =
  'Supervised session did not report the port of exactly the event endpoint it was asked for.';

let child: FakeRuntimeChild;

beforeEach(() => {
  spawnMock.mockReset();
  child = new FakeRuntimeChild();
  spawnMock.mockReturnValue(child);
});

/** Starts a runtime, with or without a grant to serve, that reports `ready` with these fields. */
function start(labels: readonly string[], ready: object): Promise<IStartedRuntime> {
  const launched = startPlainRuntime('/work', {
    command: { executable: 'fixture-runtime', execArgs: [], entryArgs: ['runtime-entry.js'] },
    layout: { arguments: (facts) => ['--id', facts.id], transportTokenNames: [] },
    environment: {},
    ...(labels.length === 0
      ? {}
      : {
          handoff: {
            labels,
            check: () => undefined,
            write: () => undefined,
            discard: () => undefined,
          },
        }),
  });
  const { args } = onlySpawnCall(spawnMock);
  const id = args[args.indexOf('--id') + 1];
  child.emit('message', { kind: 'ready', id, ...ready });
  child.emit('message', { kind: 'acknowledged', id });
  return launched;
}

describe('the port a runtime serves its grants on', () => {
  it('is returned with the started runtime', async () => {
    await expect(start(['ci'], { grants: ['ci'], eventPort: 65_535 })).resolves.toEqual({
      id: expect.any(String),
      eventPort: 65_535,
    });
  });

  it.each([undefined, null, 0, -1, 65_536, 8123.5, '8123', Number.NaN])(
    'ends a start whose runtime was handed a grant and reports %s for it',
    async (eventPort) => {
      await expect(start(['ci'], { grants: ['ci'], eventPort })).rejects.toThrow(REFUSED);
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    },
  );

  it('is not taken from a runtime that was handed no grant', async () => {
    await expect(start([], { eventPort: 8123 })).rejects.toThrow(REFUSED);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
});
