/**
 * `exit` is not ordered against a child's pipes: a `result` the worker had already written and flushed,
 * or the last of its stderr, can still be unread when the parent is told the worker exited. These cases
 * deliver the events in that order to the real result controller, so the order is not left to the
 * host's scheduling.
 */
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createChildProcessSubagentResult } from '../child-process-subagent-runner-result.js';
import { createSendChannel } from '../child-process-subagent-send.js';
import { captureChildStderr } from '../child-process-subagent-transport.js';

import type { ISubagentJobStart } from '@robota-sdk/agent-executor';
import type { ChildProcess } from 'node:child_process';

import type { ISubagentWorkerStartPayload } from '../child-process-subagent-ipc.js';

/** Longer than the controller's wait for a child's pipes to close after `exit`. */
const PAST_THE_EXIT_WAIT_MS = 10_000;

const job: ISubagentJobStart = {
  taskId: 'agent_1',
  request: {
    permissionPolicy: 'inherit-allowlist',
    agentType: 'tester',
    label: 'Tester',
    parentSessionId: 'session_1',
    mode: 'background',
    depth: 1,
    cwd: process.cwd(),
    prompt: 'do work',
  },
};

/** A child that is only an event source: these cases never start it, they only report what it did. */
class FakeChild extends EventEmitter {
  connected = true;

  constructor(readonly stderr: PassThrough | null = null) {
    super();
  }

  send(_message: unknown, callback?: (error: Error | null) => void): boolean {
    callback?.(null);
    return true;
  }

  closeChannel(): void {
    this.connected = false;
    this.emit('disconnect');
  }
}

function startJob(child: FakeChild) {
  captureChildStderr(child as unknown as ChildProcess);
  return createChildProcessSubagentResult({
    runtime: { job, child: child as unknown as ChildProcess, killGraceMs: 10 },
    payload: new Promise<ISubagentWorkerStartPayload>(() => undefined),
    resolveTranscriptPath: () => undefined,
    permissionAbort: new AbortController(),
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a worker reported as exited before its result was read', () => {
  it('still delivers a result that arrives after the exit, before the channel closes', async () => {
    const child = new FakeChild();
    const result = startJob(child);

    child.emit('exit', 0, null);
    child.emit('message', { type: 'result', output: 'done' });
    child.closeChannel();

    await expect(result).resolves.toEqual({ taskId: 'agent_1', output: 'done' });
  });

  it('reports a worker that exited without a result once its channel has closed', async () => {
    const child = new FakeChild();
    const result = startJob(child);

    child.emit('exit', 1, null);
    child.closeChannel();

    await expect(result).rejects.toThrow('Subagent worker exited before result: exit code 1');
  });

  it('reports a worker whose channel was already closed at exit without waiting', async () => {
    const child = new FakeChild();
    const result = startJob(child);

    child.connected = false;
    child.emit('exit', 0, null);

    await expect(result).rejects.toThrow('Subagent worker exited before result: exit code 0');
  });

  it('reports a worker whose channel never closes after the wait', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const result = startJob(child);
    const failed = expect(result).rejects.toThrow('Subagent worker exited before result: signal');

    child.emit('exit', null, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(PAST_THE_EXIT_WAIT_MS);

    await failed;
  });
});

describe('a worker reported as exited before its stderr was read', () => {
  it('names the cause it wrote last, delivered after the exit and the close of its channel', async () => {
    const stderr = new PassThrough();
    const child = new FakeChild(stderr);
    const result = startJob(child);

    child.emit('exit', 1, null);
    child.closeChannel();
    stderr.end('FATAL: the cause');

    await expect(result).rejects.toThrow(
      'Subagent worker exited before result: exit code 1: FATAL: the cause',
    );
  });

  it('still delivers a result that arrives after its stderr has ended', async () => {
    const stderr = new PassThrough();
    const child = new FakeChild(stderr);
    const result = startJob(child);

    child.emit('exit', 0, null);
    stderr.end('a warning');
    await once(stderr, 'close');
    child.emit('message', { type: 'result', output: 'done' });
    child.closeChannel();

    await expect(result).resolves.toEqual({ taskId: 'agent_1', output: 'done' });
  });

  it('names what it has read when a descendant keeps stderr open past the wait', async () => {
    vi.useFakeTimers();
    const stderr = new PassThrough();
    const child = new FakeChild(stderr);
    const result = startJob(child);
    const failed = expect(result).rejects.toThrow('exit code 1: FATAL: the cause');

    child.emit('exit', 1, null);
    child.closeChannel();
    stderr.write('FATAL: the cause');
    await vi.advanceTimersByTimeAsync(PAST_THE_EXIT_WAIT_MS);

    await failed;
  });
});

describe('a follow-up prompt to a worker that exits right after answering', () => {
  it('is reported as taken when the answer arrives after the exit, before the channel closes', async () => {
    const child = new FakeChild();
    const taken = createSendChannel(child as unknown as ChildProcess)('continue');

    child.emit('exit', 0, null);
    child.emit('message', { type: 'send_accepted', sendId: 1 });
    child.closeChannel();

    await expect(taken).resolves.toBeUndefined();
  });

  it('is reported as dropped when the channel closes without an answer', async () => {
    const child = new FakeChild();
    const taken = createSendChannel(child as unknown as ChildProcess)('continue');

    child.emit('exit', 0, null);
    child.closeChannel();

    await expect(taken).rejects.toThrow('The job ended before it took the prompt.');
  });
});
