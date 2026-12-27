import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { holdProcessMarker, leaveProcessMarker } from '@robota-sdk/agent-os/node-lock/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdExclusiveFileLock, withExclusiveFileLock } from '../exclusive-file-lock.js';

let dir: string;
let lockPath: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'exclusive-lock-')));
  lockPath = join(dir, 'x.lock');
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

/** A critical section that stays in until `release`. */
function section(order: string[], name: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  return {
    release,
    critical: async (): Promise<void> => {
      order.push(`${name}:in`);
      await released;
      order.push(`${name}:out`);
    },
  };
}

describe('withExclusiveFileLock', () => {
  it('runs holders one at a time and removes the lock afterwards', async () => {
    const order: string[] = [];
    const a = section(order, 'a');
    const b = section(order, 'b');
    const first = withExclusiveFileLock(lockPath, a.critical);
    const second = withExclusiveFileLock(lockPath, b.critical);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(order).toEqual(['a:in']);
    a.release();
    b.release();
    await first;
    await vi.advanceTimersByTimeAsync(25);
    await second;
    expect(order).toEqual(['a:in', 'a:out', 'b:in', 'b:out']);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('takes the marker as soon as a killed process stops holding it', async () => {
    const held = holdProcessMarker(lockPath, 'writer');
    try {
      const past = new Date(0);
      utimesSync(held.path, past, past);
      await expect(holdExclusiveFileLock(lockPath, { timeoutMs: 0 })).rejects.toThrow(/timed out/);
    } finally {
      held.abandon();
    }
    await expect(withExclusiveFileLock(lockPath, async () => 'ran')).resolves.toBe('ran');
    expect(existsSync(lockPath)).toBe(false);
  });

  it('never takes over an old or foreign marker by age', async () => {
    const marker = leaveProcessMarker(lockPath, 'writer', { device: 'another-mount' });
    const past = new Date(0);
    utimesSync(marker, past, past);
    await expect(holdExclusiveFileLock(lockPath, { timeoutMs: 0 })).rejects.toThrow(/timed out/);
    expect(existsSync(marker)).toBe(true);
  });

  it('never reclaims a lock file of an earlier build without evidence', async () => {
    writeFileSync(lockPath, 'legacy');
    const past = new Date(0);
    utimesSync(lockPath, past, past);
    await expect(holdExclusiveFileLock(lockPath, { timeoutMs: 0 })).rejects.toThrow(/timed out/);
    expect(readFileSync(lockPath, 'utf8')).toBe('legacy');
  });

  it('ends only the wait for a live lock when the timeout expires', async () => {
    const held = await holdExclusiveFileLock(lockPath);
    try {
      const refused = expect(
        withExclusiveFileLock(lockPath, async () => 'ran', { timeoutMs: 60, pollMs: 10 }),
      ).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(60);
      await refused;
      expect(existsSync(lockPath)).toBe(true);
    } finally {
      held.release();
    }
  });
});

it('reports removal once, leaving a replacement intact', async () => {
  const lost = vi.fn();
  const lock = await holdExclusiveFileLock(lockPath, { onLost: lost });
  rmSync(lockPath, { recursive: true });
  writeFileSync(lockPath, 'replacement');
  await vi.advanceTimersToNextTimerAsync();
  expect(lost).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  lock.release();
  expect(readFileSync(lockPath, 'utf8')).toBe('replacement');
});
