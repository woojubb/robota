import { Duplex, PassThrough } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeRuntimeChild, onlySpawnCall } from './helpers/fake-runtime-child.js';

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: spawnMock,
}));

import { startSpawnerRuntime, type IRuntimeStartRequest } from '../runtime-process-launch.js';

const request: IRuntimeStartRequest = {
  command: { executable: 'fixture-runtime', execArgs: [], entryArgs: ['runtime-entry.js'] },
  layout: { arguments: (facts) => ['--id', facts.id], transportTokenNames: [] },
  environment: {},
};

/** A pair the runtime holds the other end of and never answers on. */
function silentPair(): Duplex {
  return new Duplex({ read: () => undefined, write: (_chunk, _encoding, done) => done() });
}

let child: FakeRuntimeChild;

beforeEach(() => {
  spawnMock.mockReset();
  child = new FakeRuntimeChild();
  spawnMock.mockReturnValue(child);
});

describe('spawner runtime launch', () => {
  it('ends a start whose runtime is ready but has not answered the pair at the deadline', async () => {
    const deadline = new AbortController();
    const pair = silentPair();
    child.stdio = [null, null, child.stderr, null, pair];
    const launched = startSpawnerRuntime('/work', { ...request, deadline: deadline.signal });
    const { args } = onlySpawnCall(spawnMock);
    const id = args[args.indexOf('--id') + 1];
    child.emit('message', { kind: 'ready', id });
    child.emit('message', { kind: 'acknowledged', id });
    deadline.abort();
    await expect(launched).rejects.toThrow('Supervised session did not become ready in time.');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(pair.destroyed).toBe(true);
  });

  it('reports why the runtime died when its pair is the first thing seen to end', async () => {
    const pair = new PassThrough();
    child.stdio = [null, null, child.stderr, null, pair];
    const launched = startSpawnerRuntime('/work', request);
    pair.destroy(new Error('read ECONNRESET'));
    child.stderr.write('No keyring.\n');
    await expect(launched).rejects.toThrow('No keyring.');
  });

  it('fails the start when the child has no pair descriptor to exchange on', async () => {
    child.stdio = [null, null, child.stderr, null, null];
    await expect(startSpawnerRuntime('/work', request)).rejects.toThrow(
      'Supervised session could not receive its spawner pair.',
    );
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
});
