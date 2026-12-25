import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeRuntimeChild, onlySpawnCall } from './helpers/fake-runtime-child.js';

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: spawnMock,
}));

import { startPlainRuntime, type IStartedRuntime } from '../runtime-process-launch.js';

const NOT_READY = 'Supervised session did not become ready in time.';

function start(deadline?: AbortSignal): Promise<IStartedRuntime> {
  return startPlainRuntime('/work', {
    command: { executable: 'fixture-runtime', execArgs: [], entryArgs: ['runtime-entry.js'] },
    layout: {
      arguments: (facts) => ['--id', facts.id],
      transportTokenNames: [],
      refusalText: (code) => (code === 'daemon-no-endpoint' ? 'No endpoint.' : undefined),
    },
    environment: {},
    ...(deadline === undefined ? {} : { deadline }),
  });
}

function launchedId(): string {
  const { args } = onlySpawnCall(spawnMock);
  return args[args.indexOf('--id') + 1] as string;
}

/** Told to end, the child writes `lastWords` on its way out. */
function endSaying(lastWords: string): void {
  child.kill = vi.fn(() => {
    child.signalCode = 'SIGTERM';
    child.stderr.end(lastWords);
    queueMicrotask(() => child.emit('exit'));
    return true;
  });
}

/** The child exits by itself; its stderr is still being delivered. */
function exit(): void {
  child.exitCode = 1;
  child.emit('exit');
}

let child: FakeRuntimeChild;

beforeEach(() => {
  spawnMock.mockReset();
  child = new FakeRuntimeChild();
  spawnMock.mockReturnValue(child);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the deadline of a runtime start', () => {
  it('ends a runtime that has not reported ready when the caller’s deadline fires', async () => {
    const deadline = new AbortController();
    const launched = start(deadline.signal);
    expect(child.kill).not.toHaveBeenCalled();
    deadline.abort();
    await expect(launched).rejects.toThrow(NOT_READY);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(child.connected).toBe(false);
  });

  it('ends a runtime that is ready but has not confirmed the acknowledgement', async () => {
    const deadline = new AbortController();
    const launched = start(deadline.signal);
    child.emit('message', { kind: 'ready', id: launchedId() });
    expect(child.send).toHaveBeenCalledOnce();
    deadline.abort();
    await expect(launched).rejects.toThrow(NOT_READY);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('fails a start whose deadline has already passed', async () => {
    await expect(start(AbortSignal.abort())).rejects.toThrow(NOT_READY);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('hears a runtime that died in time, though the launcher sees the deadline first', async () => {
    const deadline = new AbortController();
    const launched = start(deadline.signal);
    deadline.abort();
    exit();
    child.stderr.end('No provider configuration found.\n');
    await expect(launched).rejects.toThrow('No provider configuration found.');
  });

  it('leaves a started runtime alone when the deadline fires later', async () => {
    const deadline = new AbortController();
    const launched = start(deadline.signal);
    const id = launchedId();
    child.emit('message', { kind: 'ready', id });
    child.emit('message', { kind: 'acknowledged', id });
    await expect(launched).resolves.toEqual({ id });
    deadline.abort();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('gives a start twenty seconds when the caller sets no deadline', async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    const launched = start();
    expect(timeout.mock.calls).toEqual([[20_000]]);
    limit.abort();
    await expect(launched).rejects.toThrow(NOT_READY);
  });

  it('reports what the runtime had said by then, not what it says about being ended', async () => {
    const deadline = new AbortController();
    const launched = start(deadline.signal);
    child.stderr.write('Waiting for the workspace lock.\n');
    endSaying('Stopped during readiness.\n');
    deadline.abort();
    await expect(launched).rejects.toThrow(/^Waiting for the workspace lock\.$/u);
  });
});

describe('the end of a runtime whose start failed', () => {
  /** A start the runtime refused, whose process outlives every signal until `leave`. */
  function refused(deadline?: AbortSignal) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    child.kill = vi.fn(() => true);
    const outcome = start(deadline).catch((error: unknown) => error);
    child.emit('message', { kind: 'error', id: launchedId(), code: 'daemon-no-endpoint' });
    const leave = (): void => {
      child.signalCode = 'SIGTERM';
      child.emit('exit');
    };
    return { outcome, leave };
  }

  it.each([
    ['without a deadline', undefined],
    ['with a deadline far away', new AbortController().signal],
  ])('is asked for during two seconds, and then made, %s', async (_name, deadline) => {
    const { outcome, leave } = refused(deadline);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(vi.mocked(child.kill).mock.calls).toEqual([['SIGTERM']]);
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.mocked(child.kill).mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    leave();
    expect(await outcome).toEqual(new Error('No endpoint.'));
  });

  it('is reported as unconfirmed two seconds after it was made', async () => {
    const { outcome } = refused();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await outcome).toEqual(new Error('No endpoint. Process exit could not be confirmed.'));
  });

  it('is waited for until the deadline of the caller when that is later', async () => {
    const { outcome, leave } = refused(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(3_600_000);
    leave();
    expect(await outcome).toEqual(new Error('No endpoint.'));
  });
});

describe('what a runtime that died early wrote to stderr', () => {
  it('is read to its end, however long its delivery takes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const launched = start();
    child.stderr.write('No provider ');
    exit();
    await vi.advanceTimersByTimeAsync(900);
    child.stderr.end('configuration found.\n');
    await expect(launched).rejects.toThrow(/^No provider configuration found\.$/u);
  });

  it('is read to its end from a runtime that only closed its channel, which is ended first', async () => {
    const launched = start();
    child.stderr.write('Crashed: ');
    endSaying('out of memory.\n');
    child.connected = false;
    child.emit('disconnect');
    await expect(launched).rejects.toThrow(/^Crashed: out of memory\.$/u);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('is reported after at most a second when a descendant keeps the pipe open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const launched = start();
    const outcome = launched.catch((error: unknown) => error);
    child.stderr.write('Crashed while its server kept running.\n');
    exit();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await outcome).toEqual(new Error('Crashed while its server kept running.'));
    expect(child.stderr.destroyed).toBe(true);
  });

  it('gives way to the refusal the runtime sent before it left, delivered after its exit', async () => {
    const launched = start();
    child.stderr.write('Some trace.\n');
    exit();
    child.emit('message', { kind: 'error', id: launchedId(), code: 'daemon-no-endpoint' });
    child.stderr.end();
    await expect(launched).rejects.toThrow(/^No endpoint\.$/u);
  });
});
