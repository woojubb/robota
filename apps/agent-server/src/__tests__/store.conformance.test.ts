import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import type { IRunRecord } from '../platform/records.js';
import type { IPlatformStore } from '../platform/store.js';
import { MemoryStore } from '../store/memory.js';
import { executeStoreCall, RemoteStore } from '../store/remote.js';
import { SqliteStore, type ISqlExecutor, type TSqlValue } from '../store/sqlite.js';

function sqliteStore(): SqliteStore {
  const db = new DatabaseSync(':memory:');
  const executor: ISqlExecutor = {
    all: (sql, ...params) =>
      db.prepare(sql).all(...(params as TSqlValue[])) as Record<string, TSqlValue>[],
    run: (sql, ...params) => void db.prepare(sql).run(...(params as TSqlValue[])),
    transaction: (fn) => {
      db.exec('BEGIN');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return new SqliteStore(executor);
}

/** Calls cross a real JSON boundary, as they do between a container and the host that owns the data. */
function remoteStore(): IPlatformStore {
  const host = sqliteStore();
  const doFetch = (async (_url: unknown, init?: RequestInit) => {
    const { method, args } = JSON.parse(String(init?.body)) as { method: string; args: unknown[] };
    return new Response(JSON.stringify({ result: await executeStoreCall(host, method, args) }));
  }) as typeof fetch;
  return new RemoteStore('http://store.internal/rpc', doFetch);
}

const P = 'p_aaaaaaaaaaaaaaaa';
const room = { maxConcurrentRuns: 2, dailyTokenLimit: 100, day: '2026-12-06' };
const run = (id: string, digest = id, createdAt = '2026-12-06T10:00:00.000Z'): IRunRecord => ({
  id,
  projectId: P,
  status: 'queued',
  input: 'x',
  model: 'm',
  requestDigest: digest,
  createdAt,
});

const adapters: [string, () => IPlatformStore][] = [
  ['memory', () => new MemoryStore()],
  ['sqlite', sqliteStore],
  ['remote over sqlite', remoteStore],
];

describe.each(adapters)('store conformance: %s', (_name, make) => {
  it('admits idempotently and detects a changed request', async () => {
    const store = make();
    expect((await store.admitRun(run('run-aaaaaaaa'), room)).outcome).toBe('created');
    expect((await store.admitRun(run('run-aaaaaaaa'), room)).outcome).toBe('existing');
    expect((await store.admitRun(run('run-aaaaaaaa', 'other'), room)).outcome).toBe('conflict');
  });

  it('enforces concurrency and the daily token limit', async () => {
    const store = make();
    await store.admitRun(run('run-00000001'), room);
    await store.admitRun(run('run-00000002'), room);
    expect(await store.admitRun(run('run-00000003'), room)).toEqual({
      outcome: 'quota_exceeded',
      reason: 'concurrency',
    });

    const ref = { projectId: P, runId: 'run-00000001' };
    await store.claimRun(ref, 'w', '2026-12-06T10:00:01.000Z', '2026-12-06T10:10:00.000Z');
    await store.settleRun(ref, 'w', {
      status: 'succeeded',
      finishedAt: '2026-12-06T10:00:02.000Z',
      usage: { promptTokens: 60, completionTokens: 50, status: 'reported' },
    });
    expect(await store.usageForDay(P, '2026-12-06')).toEqual({
      promptTokens: 60,
      completionTokens: 50,
      runs: 1,
    });
    expect(await store.admitRun(run('run-00000004'), room)).toEqual({
      outcome: 'quota_exceeded',
      reason: 'daily_tokens',
    });
  });

  it('claims once and fences settlement by lease owner', async () => {
    const store = make();
    await store.admitRun(run('run-claimed1'), room);
    const ref = { projectId: P, runId: 'run-claimed1' };
    const lease = '2026-12-06T10:10:00.000Z';
    expect((await store.claimRun(ref, 'a', '2026-12-06T10:00:01.000Z', lease))?.status).toBe(
      'running',
    );
    expect(await store.claimRun(ref, 'b', '2026-12-06T10:00:02.000Z', lease)).toBeUndefined();
    expect(
      await store.settleRun(ref, 'b', {
        status: 'succeeded',
        finishedAt: '2026-12-06T10:00:03.000Z',
      }),
    ).toBeUndefined();
    expect(
      await store.settleRun(ref, undefined, {
        status: 'failed',
        finishedAt: '2026-12-06T10:00:03.000Z',
      }),
    ).toBeUndefined();
    expect(
      (
        await store.settleRun(ref, 'a', {
          status: 'succeeded',
          finishedAt: '2026-12-06T10:00:04.000Z',
          output: 'ok',
        })
      )?.output,
    ).toBe('ok');
    expect((await store.getRun(P, 'run-claimed1'))?.lease).toBeUndefined();
  });

  it('cancels a queued run at once and drops the output of a running run asked to cancel', async () => {
    const store = make();
    await store.admitRun(run('run-queued01'), room);
    expect(
      (
        await store.requestCancel(
          { projectId: P, runId: 'run-queued01' },
          '2026-12-06T10:00:05.000Z',
        )
      )?.status,
    ).toBe('cancelled');

    await store.admitRun(run('run-running1'), room);
    const ref = { projectId: P, runId: 'run-running1' };
    await store.claimRun(ref, 'a', '2026-12-06T10:00:01.000Z', '2026-12-06T10:10:00.000Z');
    await store.requestCancel(ref, '2026-12-06T10:00:05.000Z');
    const settled = await store.settleRun(ref, 'a', {
      status: 'succeeded',
      finishedAt: '2026-12-06T10:00:06.000Z',
      output: 'late',
    });
    expect(settled?.status).toBe('cancelled');
    expect(settled?.output).toBeUndefined();
  });

  it('finds queued and expired runs', async () => {
    const store = make();
    await store.admitRun(run('run-oldqueue', 'a', '2026-12-06T09:00:00.000Z'), room);
    await store.admitRun(run('run-expired1', 'b', '2026-12-06T09:00:00.000Z'), room);
    await store.claimRun(
      { projectId: P, runId: 'run-expired1' },
      'dead',
      '2026-12-06T09:00:01.000Z',
      '2026-12-06T09:10:00.000Z',
    );
    const stuck = await store.findStuckRuns(
      '2026-12-06T10:00:00.000Z',
      '2026-12-06T09:59:00.000Z',
      10,
    );
    expect(stuck.queued).toEqual([{ projectId: P, runId: 'run-oldqueue' }]);
    expect(stuck.expired).toEqual([{ projectId: P, runId: 'run-expired1' }]);
  });

  it('resolves keys by digest and lists runs newest first', async () => {
    const store = make();
    await store.putKey({
      id: 'k_aaaaaaaaaaaaaaaa',
      projectId: P,
      label: 'l',
      digest: 'd1',
      prefix: 'rk_abcde',
      createdAt: '2026-12-06T10:00:00.000Z',
    });
    expect((await store.findKeyByDigest('d1'))?.id).toBe('k_aaaaaaaaaaaaaaaa');
    expect(await store.findKeyByDigest('nope')).toBeUndefined();
    await store.admitRun(run('run-first001', 'a', '2026-12-06T10:00:00.000Z'), {
      ...room,
      maxConcurrentRuns: 9,
    });
    await store.admitRun(run('run-second01', 'b', '2026-12-06T10:00:09.000Z'), {
      ...room,
      maxConcurrentRuns: 9,
    });
    expect((await store.listRuns(P, 10)).map((r) => r.id)).toEqual([
      'run-second01',
      'run-first001',
    ]);
  });
});
