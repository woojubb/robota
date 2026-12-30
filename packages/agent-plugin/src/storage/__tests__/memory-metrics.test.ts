import { describe, expect, it } from 'vitest';
import { MemoryPerformanceStorage } from '../../performance/storages/memory-storage';
import { MemoryUsageStorage } from '../../usage/storages/memory-storage';

function performance(maxEntries: number) {
  const store = new MemoryPerformanceStorage(maxEntries);
  return {
    store,
    save: (operation: string, time: number) =>
      store.save({
        operation,
        timestamp: new Date(time),
        duration: 1,
        success: true,
        errorCount: 0,
      }),
    read: store.getMetrics.bind(store),
    count: async () => (await store.getAggregatedStats()).totalOperations,
  };
}

function usage(maxEntries: number) {
  const store = new MemoryUsageStorage(maxEntries);
  return {
    store,
    save: (conversationId: string, time: number) =>
      store.save({
        conversationId,
        timestamp: new Date(time),
        duration: 1,
        success: true,
        provider: 'test',
        model: 'test',
        requestCount: 1,
        tokensUsed: { input: 1, output: 1, total: 2 },
      }),
    read: store.getStats.bind(store),
    count: async () => (await store.getAggregatedStats()).totalRequests,
  };
}

describe.each([
  { name: 'performance', create: performance },
  { name: 'usage', create: usage },
])('$name memory retention', ({ create }) => {
  it.each([0, -1, 1.5, Number.NaN])('rejects invalid capacity %s', (capacity) => {
    expect(() => create(capacity)).toThrow('Max entries must be a positive integer');
  });

  it('retains just the last write at capacity one, even when timestamps arrive out of order', async () => {
    const { save, read, count } = create(1);
    await save('before', 30);
    await save('before', 20);
    await save('last', 10);
    expect(await read('before')).toEqual([]);
    expect(await read('last')).toHaveLength(1);
    expect(await count()).toBe(1);
  });

  it('combines key and inclusive date filters, preserving insertion order after eviction', async () => {
    const { save, read, store } = create(5);
    await save('match', 15);
    await save('match', 9);
    await save('match', 20);
    await save('other', 15);
    await save('match', 10);
    await save('match', 21);
    const range = { start: new Date(10), end: new Date(20) };
    expect((await read('match', range)).map((entry) => entry.timestamp.getTime())).toEqual([
      20, 10,
    ]);
    expect(await read('other', range)).toHaveLength(1);
    expect(await read(undefined, range)).toHaveLength(3);
    await store.clear();
    await save('after', 15);
    expect(await read('after', range)).toHaveLength(1);
    expect(await read()).toHaveLength(1);
  });
});
