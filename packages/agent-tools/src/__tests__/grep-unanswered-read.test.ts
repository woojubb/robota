/**
 * The system may never answer a read, as on a mount that hangs, and a file stream that is told to
 * stop is not done until its open or read returns. A search that is over ends the call all the same.
 */
import { mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { IGrepTimers } from '../builtins/isolated-grep-search.js';

const system = vi.hoisted(() => ({
  hangsAt: 'read' as 'stat' | 'read',
  statsOfHung: 0,
  announceHung: (): void => undefined,
  toldToStop: false,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: (path: string) => {
      // The walk asks for every path once, before the first read; the second time it is a reader.
      if (!path.endsWith('hung.txt') || ++system.statsOfHung < 2 || system.hangsAt !== 'stat')
        return actual.stat(path);
      system.announceHung();
      return new Promise(() => {});
    },
  };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { Readable } = await import('node:stream');
  return {
    ...actual,
    createReadStream: (file: string, options: { signal: AbortSignal }) => {
      if (!file.endsWith('hung.txt')) return actual.createReadStream(file, options);
      return new Readable({
        signal: options.signal,
        read: () => system.announceHung(),
        destroy: () => {
          system.toldToStop = true;
        },
      });
    },
  };
});

const { createGrepTool } = await import('../builtins/grep-tool.js');

let root: string;
let hung: Promise<void>;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'grep-unanswered-')));
  writeFileSync(join(root, 'hung.txt'), 'x');
  system.statsOfHung = 0;
  system.toldToStop = false;
  hung = new Promise((resolve) => {
    system.announceHung = resolve;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it.each([
  ['its deadline passes', 'stat', 'Grep search timed out'],
  ['its deadline passes', 'read', 'Grep search timed out'],
  ['its caller cancels', 'stat', 'Grep search cancelled'],
  ['its caller cancels', 'read', 'Grep search cancelled'],
] as const)('ends once %s, although a %s is never answered', async (end, hangsAt, message) => {
  system.hangsAt = hangsAt;
  const setTimer = vi.fn<IGrepTimers['setTimer']>(() => ({ clear: () => undefined }));
  const terminate = vi.spyOn(Worker.prototype, 'terminate');
  const controller = new AbortController();
  const tool = createGrepTool({ cwd: root, signal: controller.signal, timers: { setTimer } });
  const order: string[] = [];
  const outcome = tool.execute({ pattern: 'x', path: root, outputMode: 'count' }).then(
    () => 'unexpected success',
    (error: unknown) => {
      order.push('call ended');
      return error instanceof Error ? error.message : String(error);
    },
  );
  await hung;

  if (end === 'its caller cancels') controller.abort();
  else setTimer.mock.calls[0]![0]();
  (terminate.mock.contexts[0] as Worker).once('exit', () => order.push('worker ended'));

  expect(await outcome).toContain(message);
  expect(order).toEqual(['worker ended', 'call ended']);
  expect(system.toldToStop).toBe(hangsAt === 'read');
});

it('ends with the first file it refuses, although another read is never answered', async () => {
  system.hangsAt = 'read';
  const oversized = join(root, 'oversized.txt');
  writeFileSync(oversized, '');
  truncateSync(oversized, 4 * 1024 * 1024 + 1);
  const setTimer: IGrepTimers['setTimer'] = () => ({ clear: () => undefined });
  const outcome = createGrepTool({ cwd: root, timers: { setTimer } })
    .execute({ pattern: 'x', path: root, outputMode: 'count' })
    .then(
      () => 'unexpected success',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
  expect(await outcome).toContain('Grep search exceeded its byte limit');
});
