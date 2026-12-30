/**
 * Tests for BaseAIProvider.streamWithAbort() — the standard streaming wrapper.
 */

import { describe, it, expect, vi } from 'vitest';
import type { TUniversalMessage } from '../../interfaces/messages';
import { abortableStream } from '../abortable-stream';
import { AbstractAIProvider } from '../abstract-ai-provider';

// Minimal concrete provider for testing
class TestProvider extends AbstractAIProvider {
  name = 'test';
  version = '1.0.0';

  async chat(): Promise<TUniversalMessage> {
    return {
      id: '1',
      role: 'assistant',
      content: 'test',
      state: 'complete',
      timestamp: new Date(),
    };
  }

  // Expose protected method for testing
  async *testStreamWithAbort<T>(source: AsyncIterable<T>, signal?: AbortSignal): AsyncGenerator<T> {
    yield* this.streamWithAbort(source, signal);
  }
}

// Helper: create async iterable from array
async function* fromArray<T>(items: T[]): AsyncGenerator<T> {
  for (const item of items) {
    yield item;
  }
}

function createHangingIterable(onNext: () => void, onReturn: () => void): AsyncIterable<string> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<string> {
      return {
        next: () => {
          onNext();
          return new Promise<IteratorResult<string>>(() => {});
        },
        return: () => {
          onReturn();
          return Promise.resolve({ done: true, value: '' });
        },
      };
    },
  };
}

describe('BaseAIProvider.streamWithAbort', () => {
  const provider = new TestProvider();

  it.each(['throw', 'reject'] as const)(
    'preserves the read failure when cleanup fails via %s',
    async (mode) => {
      const primary = new Error('rate limited');
      const cleanup = vi.fn((): Promise<IteratorResult<string>> => {
        const secondary = new Error('cleanup failed');
        if (mode === 'throw') throw secondary;
        return Promise.reject(secondary);
      });
      const source: AsyncIterable<string> = {
        [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(primary), return: cleanup }),
      };
      await expect(abortableStream(source).next()).rejects.toBe(primary);
      expect(cleanup).toHaveBeenCalledOnce();
    },
  );

  it('closes the source when the caller stops before the end', async () => {
    let closed = false;
    async function* source(): AsyncGenerator<string> {
      try {
        yield 'first';
        yield 'second';
      } finally {
        closed = true;
      }
    }
    const stream = provider.testStreamWithAbort(source());
    await stream.next();
    await stream.return(undefined);
    expect(closed).toBe(true);
  });

  it('finishes cancellation even when close waits behind a blocked read', async () => {
    const controller = new AbortController();
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let closed = false;
    async function* source(): AsyncGenerator<string> {
      try {
        await blocked;
        yield 'late';
      } finally {
        closed = true;
      }
    }
    const stream = abortableStream(source(), controller.signal, 'direct');
    const read = stream.next();
    controller.abort();
    try {
      expect((await read).done).toBe(true);
    } finally {
      unblock();
    }
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it('yields all items when no abort', async () => {
    const items = ['a', 'b', 'c', 'd', 'e'];
    const result: string[] = [];
    for await (const item of provider.testStreamWithAbort(fromArray(items))) {
      result.push(item);
    }
    expect(result).toEqual(items);
  });

  it('stops yielding when signal is aborted', async () => {
    const controller = new AbortController();
    const items = ['a', 'b', 'c', 'd', 'e'];
    const result: string[] = [];

    for await (const item of provider.testStreamWithAbort(fromArray(items), controller.signal)) {
      result.push(item);
      if (result.length === 2) controller.abort();
    }

    // Should stop — abort fires, next setImmediate cycle checks it
    expect(result.length).toBeLessThan(5);
    expect(result).toContain('a');
    expect(result).toContain('b');
  });

  it('stops immediately when signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const items = ['a', 'b', 'c'];
    const result: string[] = [];

    for await (const item of provider.testStreamWithAbort(fromArray(items), controller.signal)) {
      result.push(item);
    }

    expect(result).toHaveLength(0);
  });

  it('stops while waiting for the next stream item when signal aborts', async () => {
    const controller = new AbortController();
    let returned = false;
    let reportWaiting!: () => void;
    const waiting = new Promise<void>((resolve) => {
      reportWaiting = resolve;
    });
    const result: string[] = [];
    const consuming = (async (): Promise<void> => {
      for await (const item of provider.testStreamWithAbort(
        createHangingIterable(reportWaiting, () => {
          returned = true;
        }),
        controller.signal,
      )) {
        result.push(item);
      }
    })();

    await waiting;
    controller.abort();
    await consuming;

    expect(result).toHaveLength(0);
    expect(returned).toBe(true);
  });

  it('yields to macrotask queue periodically (allows abort between events)', async () => {
    const controller = new AbortController();
    const items = Array.from({ length: 100 }, (_, i) => `item${i}`);
    const result: string[] = [];

    // Abort once a handful of items have been pulled from the underlying source — deterministic,
    // unlike racing a real setTimeout(10) against the implementation's own real setTimeout(0)
    // per-item macrotask yields, which flakes when concurrent CI load delays macrotask scheduling.
    let pulled = 0;
    async function* countingSource(): AsyncGenerator<string> {
      for (const item of items) {
        pulled += 1;
        if (pulled === 3) controller.abort();
        yield item;
      }
    }

    for await (const item of provider.testStreamWithAbort(countingSource(), controller.signal)) {
      result.push(item);
    }

    // Should have stopped before all 100 items, after yielding at least one macrotask pause.
    expect(result.length).toBeLessThan(100);
    expect(result.length).toBeGreaterThan(0);
  });
});
