import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { NO_DEADLINE } from './grep-timers.js';

const state = vi.hoisted(() => {
  let markStarted: () => void;
  const slowReadStarted = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  return {
    slowReadStarted,
    markSlowReadStarted: () => markStarted(),
    slowReadAborted: false,
    slowReadClosed: false,
  };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { Readable } = await import('node:stream');
  return {
    ...actual,
    createReadStream: (file: string, options?: { signal?: AbortSignal }) => {
      if (!file.endsWith('slow.txt')) return actual.createReadStream(file, options);
      const stream = new Readable({ read() {} });
      stream.once('close', () => {
        state.slowReadClosed = true;
      });
      options?.signal?.addEventListener(
        'abort',
        () => {
          state.slowReadAborted = true;
          stream.destroy(new Error('read aborted'));
        },
        { once: true },
      );
      state.markSlowReadStarted();
      return stream;
    },
  };
});

const { createGrepTool } = await import('../builtins/grep-tool.js');

it('aborts and joins an in-flight read before returning cancellation', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'grep-join-')));
  try {
    writeFileSync(join(root, 'bad.txt'), 'x');
    writeFileSync(join(root, 'slow.txt'), 'x');
    const controller = new AbortController();
    const tool = createGrepTool({ cwd: root, signal: controller.signal, timers: NO_DEADLINE });
    const outcome = tool.execute({ pattern: 'x', path: root, outputMode: 'count' }).then(
      () => 'unexpected success',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await state.slowReadStarted;
    controller.abort();
    expect(await outcome).toContain('Grep search cancelled');
    expect(state.slowReadAborted).toBe(true);
    expect(state.slowReadClosed).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
