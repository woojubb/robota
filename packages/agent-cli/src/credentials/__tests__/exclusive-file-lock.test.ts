import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdExclusiveFileLock, withExclusiveFileLock } from '../exclusive-file-lock.js';

let dir: string;
let lockPath: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'exclusive-lock-')));
  lockPath = join(dir, 'x.lock');
  // The clock and the timers of the heartbeat and the poll, from the current time on: they run in
  // the order the test advances them, against the file times the lock writes from the same clock.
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

  it('takes over a lock left by a holder that died', async () => {
    writeFileSync(lockPath, 'dead-holder');
    const past = new Date(Date.now() - 120_000);
    utimesSync(lockPath, past, past);
    const ran = withExclusiveFileLock(lockPath, async () => 'ran');
    await vi.advanceTimersByTimeAsync(25);
    await expect(ran).resolves.toBe('ran');
  });

  it('a live holder slower than the stale window keeps its lock', async () => {
    const order: string[] = [];
    const slow = section(order, 'slow');
    const options = { staleMs: 150, pollMs: 10 };
    const holding = withExclusiveFileLock(lockPath, slow.critical, options);
    const next = withExclusiveFileLock(lockPath, async () => void order.push('next:in'), options);
    // Many stale windows, the other holder polling all along.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(order).toEqual(['slow:in']);
    slow.release();
    await holding;
    await vi.advanceTimersByTimeAsync(10);
    await next;
    expect(order).toEqual(['slow:in', 'slow:out', 'next:in']);
  });

  it('gives up on a live lock after the timeout instead of waiting forever', async () => {
    writeFileSync(lockPath, 'live-holder');
    const refused = expect(
      withExclusiveFileLock(lockPath, async () => 'ran', { timeoutMs: 60, pollMs: 10 }),
    ).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(60);
    await refused;
    expect(existsSync(lockPath)).toBe(true);
  });
});

describe('holdExclusiveFileLock — a holder that lost its lock', () => {
  it('is told once when another holder took the lock over, and leaves that lock alone', async () => {
    const lost = vi.fn();
    const lock = await holdExclusiveFileLock(lockPath, { staleMs: 150, onLost: lost });
    // What a takeover leaves after this holder stalled past the stale window (e.g. a sleeping machine).
    writeFileSync(lockPath, 'the-holder-that-took-over');
    await vi.advanceTimersByTimeAsync(50);
    expect(lost).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(lost).toHaveBeenCalledTimes(1);
    lock.release();
    expect(readFileSync(lockPath, 'utf8')).toBe('the-holder-that-took-over');
  });

  it('is told when its lock is gone', async () => {
    const lost = vi.fn();
    const lock = await holdExclusiveFileLock(lockPath, { staleMs: 150, onLost: lost });
    unlinkSync(lockPath);
    await vi.advanceTimersByTimeAsync(50);
    expect(lost).toHaveBeenCalledTimes(1);
    lock.release();
  });

  it('is not told anything while it keeps its lock, however long it holds it', async () => {
    const lost = vi.fn();
    const lock = await holdExclusiveFileLock(lockPath, { staleMs: 150, onLost: lost });
    await vi.advanceTimersByTimeAsync(1_000);
    lock.release();
    expect(lost).not.toHaveBeenCalled();
  });
});
