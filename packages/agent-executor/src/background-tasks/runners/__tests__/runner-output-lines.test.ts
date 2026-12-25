/**
 * What both shell runners make of their child's output when the pipe cuts it at arbitrary places.
 * The child is a double, because no real process decides where its output is cut.
 */

import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createManagedShellProcessRunner } from '../managed-shell-process-runner.js';
import { createScheduledTaskRunner } from '../scheduled-task-runner.js';
import koreanText from '../../__tests__/__fixtures__/korean-text.json';

import type { IBackgroundTaskHandle } from '../../types.js';

const children = vi.hoisted(
  () => [] as Array<EventEmitter & { stdout: EventEmitter; stderr: EventEmitter }>,
);

vi.mock('node:child_process', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  return {
    spawn: vi.fn(() => {
      const child = Object.assign(new Emitter(), {
        pid: 4242,
        stdin: { once: vi.fn(), off: vi.fn(), end: vi.fn() },
        stdout: new Emitter(),
        stderr: new Emitter(),
      });
      children.push(child);
      return child;
    }),
  };
});

const request = {
  command: 'sentinel',
  shell: '/bin/sh',
  mode: 'background' as const,
  parentSessionId: 'session_1',
  depth: 0,
  cwd: process.cwd(),
};

function startProcess(): IBackgroundTaskHandle {
  return createManagedShellProcessRunner().start({
    taskId: 'process_1',
    request: { ...request, kind: 'process', label: 'process' },
  });
}

/** A schedule that fires once, so its result carries the log as it stood when the fire ended. */
function startOneShot(): IBackgroundTaskHandle {
  const handle = createScheduledTaskRunner({ timezone: 'UTC' }).start({
    taskId: 'scheduled_1',
    request: {
      ...request,
      kind: 'scheduled',
      label: 'scheduled',
      cronExpression: '2026-01-01T00:00:01',
    },
  });
  vi.advanceTimersByTime(1000);
  return handle;
}

async function readLines(handle: IBackgroundTaskHandle): Promise<string[]> {
  if (!handle.readLog) throw new Error('readLog should be supported');
  return (await handle.readLog()).lines;
}

describe.each([
  { kind: 'process', start: startProcess },
  { kind: 'scheduled', start: startOneShot },
])('the output of a $kind task', ({ start }) => {
  beforeEach(() => {
    children.length = 0;
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00.000Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is logged by line and character, not by chunk, and complete when the result is', async () => {
    const word = koreanText.hangulSyllableThenLatinA;
    const bytes = Buffer.from(`one ${word}\n`);
    const handle = start();
    const child = children[0];
    if (!child) throw new Error('the task should have started a child');

    child.stdout.emit('data', bytes.subarray(0, 5));
    child.stdout.emit('data', bytes.subarray(5));
    child.stderr.emit('data', Buffer.from('Password: '));
    expect(await readLines(handle)).toEqual([`[stdout] one ${word}`, '[stderr] Password: ']);

    child.stdout.emit('data', Buffer.from(`last ${word}`).subarray(0, 6));
    child.emit('close', 0, null);
    const result = await handle.result;

    expect(result.output).toContain(`one ${word}`);
    expect(result.output).toContain('last \uFFFD');
    expect(await readLines(handle)).toEqual([
      `[stdout] one ${word}`,
      '[stdout] last \uFFFD',
      '[stderr] Password: ',
    ]);
  });
});
