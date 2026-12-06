import { describe, expect, it } from 'vitest';

import { FixtureExecutor } from '../execution/fixture-executor.js';
import type { IRunRecord } from '../platform/records.js';
import { MemoryStore } from '../store/memory.js';
import { RunWorker, type IRunDispatcher } from '../worker/worker.js';

function queued(id: string, createdAt: string): IRunRecord {
  return {
    id,
    projectId: 'p_aaaaaaaaaaaaaaaa',
    status: 'queued',
    input: 'x',
    model: 'fixture-echo',
    requestDigest: id,
    createdAt,
  };
}
const admission = { maxConcurrentRuns: 10, dailyTokenLimit: 1_000_000, day: '2026-12-06' };

describe('worker recovery', () => {
  it('redispatches lost queued runs and settles an abandoned running run as interrupted', async () => {
    let clock = new Date('2026-12-06T10:00:00Z');
    const store = new MemoryStore();
    const worker = new RunWorker(store, new FixtureExecutor(), {
      owner: 'w1',
      leaseMs: 60_000,
      redispatchAfterMs: 30_000,
      now: () => clock,
    });
    await store.admitRun(queued('run-lost-queued', clock.toISOString()), admission);
    await store.admitRun(queued('run-abandoned', clock.toISOString()), admission);
    const ref = { projectId: 'p_aaaaaaaaaaaaaaaa', runId: 'run-abandoned' };
    await store.claimRun(
      ref,
      'dead-worker',
      clock.toISOString(),
      new Date(clock.getTime() + 60_000).toISOString(),
    );

    clock = new Date('2026-12-06T10:05:00Z');
    const dispatched: string[] = [];
    const dispatcher: IRunDispatcher = {
      dispatch: (r) => void dispatched.push(r.runId),
      sweep: () => undefined,
    };
    const summary = await worker.recover(dispatcher);

    expect(summary).toEqual({ redispatched: 1, interrupted: 1 });
    expect(dispatched).toEqual(['run-lost-queued']);
    const abandoned = await store.getRun(ref.projectId, ref.runId);
    expect(abandoned?.status).toBe('failed');
    expect(abandoned?.error?.code).toBe('interrupted');
    expect(abandoned?.usage?.status).toBe('unknown');
  });

  it('never claims a run twice', async () => {
    const store = new MemoryStore();
    await store.admitRun(queued('run-once-only', '2026-12-06T10:00:00Z'), admission);
    const ref = { projectId: 'p_aaaaaaaaaaaaaaaa', runId: 'run-once-only' };
    const lease = '2026-12-06T10:10:00Z';
    expect(await store.claimRun(ref, 'a', '2026-12-06T10:00:01Z', lease)).toBeDefined();
    expect(await store.claimRun(ref, 'b', '2026-12-06T10:00:02Z', lease)).toBeUndefined();
    expect(
      await store.settleRun(ref, 'b', { status: 'succeeded', finishedAt: '2026-12-06T10:00:03Z' }),
    ).toBeUndefined();
  });
});
