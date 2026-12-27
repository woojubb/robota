import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, onTestFinished, vi } from 'vitest';

import { tryHoldStoreLock } from '../store-lock.js';

const gap = vi.hoisted(() => ({ beforeAcquire: undefined as (() => void) | undefined }));

vi.mock('@robota-sdk/agent-os/node-lock', async (importOriginal) => {
  const locks = await importOriginal<typeof import('@robota-sdk/agent-os/node-lock')>();
  return {
    ...locks,
    createProcessMarkers(path: string) {
      gap.beforeAcquire?.();
      return locks.createProcessMarkers(path);
    },
  };
});

it('a waiter cannot strand an empty directory if the writer leaves during contention', () => {
  const directory = mkdtempSync(join(tmpdir(), 'store-writer-'));
  const path = join(directory, 'backend.lock');
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const first = tryHoldStoreLock(path);
  if (!first) throw new Error('Expected the first writer to acquire its marker');
  try {
    // Release as soon as a waiter tries to open the already inspected directory. The marker
    // primitive would recreate the missing directory and leave it looking like an old writer.
    gap.beforeAcquire = () => first.release();
    const waiter = tryHoldStoreLock(path);
    waiter?.release();
  } finally {
    gap.beforeAcquire = undefined;
    first.release();
  }
  expect(existsSync(path)).toBe(false);
  const next = tryHoldStoreLock(path);
  expect(next?.holds()).toBe(true);
  next?.release();
});
