import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CallError } from '../client';
import { createReader } from '../reader';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** A server whose long requests end when the test says so. */
function open() {
  const open: { wait: number; signal: AbortSignal; end(news: boolean): void; fail(): void }[] = [];
  const state = { visible: true, expecting: false, reached: [] as boolean[], out: 0 };
  const reader = createReader({
    read: (wait, signal) =>
      new Promise<boolean>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new CallError('offline')));
        open.push({ wait, signal, end: resolve, fail: () => reject(new CallError('offline')) });
      }),
    visible: () => state.visible,
    expecting: () => state.expecting,
    reached: (well) => state.reached.push(well),
    signedOut: () => (state.out += 1),
  });
  reader.begin();
  return { open, state, reader, last: () => open.at(-1)! };
}

describe('reading the changes', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('asks one long request after the other', async () => {
    const { open: asked, last } = open();
    await tick(0);
    expect(asked).toHaveLength(1);
    expect(last().wait).toBe(25);
    await tick(20_000);
    expect(asked).toHaveLength(1);
    last().end(true);
    await tick(0);
    expect(asked).toHaveLength(2);
  });

  it('stops while the page is hidden and starts at once when it is shown', async () => {
    const { open: asked, state, reader, last } = open();
    await tick(0);
    state.visible = false;
    reader.wake();
    await tick(0);
    expect(last().signal.aborted).toBe(true);
    await tick(600_000);
    expect(asked).toHaveLength(1);
    state.visible = true;
    reader.wake();
    await tick(0);
    expect(asked).toHaveLength(2);
    expect(state.reached).toEqual([]);
  });

  it('looks in from time to time while hidden when an answer is under way', async () => {
    const { open: asked, state, reader, last } = open();
    await tick(0);
    state.visible = false;
    state.expecting = true;
    reader.wake();
    await tick(0);
    expect(asked).toHaveLength(2);
    expect(last().wait).toBe(0);
    last().end(false);
    await tick(10_000);
    expect(asked).toHaveLength(2);
    await tick(10_000);
    expect(asked).toHaveLength(3);
    state.expecting = false;
    last().end(true);
    await tick(600_000);
    expect(asked).toHaveLength(3);
  });

  it('waits longer after each failure, up to half a minute, and not at all when woken', async () => {
    const { open: asked, state, reader, last } = open();
    await tick(0);
    for (const [longest, shortest] of [
      [1_000, 0],
      [2_000, 1_000],
      [4_000, 2_700],
    ] as const) {
      const before = asked.length;
      last().fail();
      await tick(shortest);
      expect(asked).toHaveLength(before);
      await tick(longest - shortest);
      expect(asked).toHaveLength(before + 1);
    }
    for (let i = 0; i < 6; i += 1) {
      last().fail();
      await tick(30_000);
    }
    expect(asked).toHaveLength(10);
    last().fail();
    await tick(10);
    reader.wake();
    await tick(0);
    expect(asked).toHaveLength(11);
    expect(state.reached).not.toContain(true);
  });

  it('gives up a request that never comes back', async () => {
    const { open: asked, state } = open();
    await tick(40_000);
    expect(state.reached).toEqual([false]);
    await tick(1_000);
    expect(asked).toHaveLength(2);
  });

  it('does not ask without end when the server answers at once and has nothing new', async () => {
    const { open: asked, last } = open();
    await tick(0);
    last().end(false);
    await tick(2_000);
    expect(asked).toHaveLength(1);
    await tick(4_000);
    expect(asked).toHaveLength(2);
  });

  it('reads once when it was ended and begun again at once', async () => {
    const { open: asked, reader } = open();
    reader.stop();
    reader.begin();
    await tick(0);
    expect(asked.filter(({ signal }) => !signal.aborted)).toHaveLength(1);
  });

  it('ends with the session', async () => {
    let out = 0;
    const reader = createReader({
      read: () => Promise.reject(new CallError('signed_out')),
      visible: () => true,
      expecting: () => false,
      reached: () => undefined,
      signedOut: () => (out += 1),
    });
    reader.begin();
    await tick(60_000);
    expect(out).toBe(1);
  });
});
