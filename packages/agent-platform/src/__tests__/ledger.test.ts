import { describe, expect, it } from 'vitest';

import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import type { IAdmissionPolicy } from '../application/ports.js';
import { DomainError } from '../kernel/errors.js';
import { STORAGES } from './storages.js';

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return 'ok';
}

describe.each(STORAGES)('directory and ledger rules over %s storage', (_name, make) => {
  async function setup(
    options: {
      limits?: { maxConcurrentRuns?: number; dailyUnitLimit?: number };
      admission?: IAdmissionPolicy;
    } = {},
  ) {
    let now = new Date('2026-12-06T10:00:00.000Z');
    const storage = make();
    const clock = () => now;
    const directory = new Directory(storage, clock, { keyPrefix: 'test_' });
    const ledger = new Ledger(storage, {
      clock,
      redispatchAfterMs: 30_000,
      ...(options.admission ? { admission: options.admission } : {}),
    });
    const project = await directory.createProject('p', options.limits);
    const admit = (id: string, capability = 'c@1', digest = id) =>
      ledger.admit({
        projectId: project.id,
        runId: id,
        capability,
        request: { id },
        requestDigest: digest,
      });
    return {
      directory,
      ledger,
      project,
      admit,
      advance: (ms: number) => (now = new Date(now.getTime() + ms)),
    };
  }

  it('wakes a watch when its run settles and returns the run as it stands at the deadline', async () => {
    const { ledger, project, admit } = await setup();
    await admit('run-watch-001');
    const ref = { projectId: project.id, runId: 'run-watch-001' };
    expect((await ledger.watch(project.id, 'run-watch-001', 30))?.status).toBe('queued');
    await ledger.claim(ref, 'w', 45_000);
    const started = Date.now();
    const watching = ledger.watch(project.id, 'run-watch-001', 20_000);
    setTimeout(() => void ledger.settle(ref, 'w', { status: 'succeeded', result: 1 }), 20);
    expect((await watching)?.status).toBe('succeeded');
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await ledger.watch(project.id, 'run-missing-01', 1_000)).toBeUndefined();
  });

  it('wakes a watch when a queued run is cancelled', async () => {
    const { ledger, project, admit } = await setup();
    await admit('run-watch-002');
    const watching = ledger.watch(project.id, 'run-watch-002', 20_000);
    setTimeout(() => void ledger.cancel(project.id, 'run-watch-002'), 20);
    expect((await watching)?.status).toBe('cancelled');
  });

  it('wakes a watch when recovery settles an abandoned run', async () => {
    const { ledger, project, admit, advance } = await setup();
    await admit('run-watch-003');
    await ledger.claim({ projectId: project.id, runId: 'run-watch-003' }, 'gone', 1_000);
    const watching = ledger.watch(project.id, 'run-watch-003', 20_000);
    advance(5_000);
    setTimeout(() => void ledger.recover(10), 20);
    expect(await watching).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
  });

  it('issues keys with the configured prefix, resolves them and forgets revoked ones', async () => {
    const { directory, project } = await setup();
    const { key, secret } = await directory.issueKey(project.id, 'k');
    expect(secret.startsWith('test_')).toBe(true);
    expect((await directory.resolveKey(secret))?.key.id).toBe(key.id);
    expect(await directory.resolveKey('test_nope')).toBeUndefined();
    await directory.revokeKey(project.id, key.id);
    expect(await directory.resolveKey(secret)).toBeUndefined();
    expect(await refusal(directory.issueKey('p_missing', 'k'))).toBe('not_found');
  });

  it('admits idempotently and detects a changed request', async () => {
    const { admit } = await setup();
    expect((await admit('run-aaaaaaaa')).created).toBe(true);
    expect((await admit('run-aaaaaaaa')).created).toBe(false);
    expect(await refusal(admit('run-aaaaaaaa', 'c@1', 'other'))).toBe('run_conflict');
  });

  it('enforces concurrency across capabilities and the daily limit per capability', async () => {
    const { directory, ledger, project, admit } = await setup({
      limits: { maxConcurrentRuns: 2, dailyUnitLimit: 10 },
    });
    await admit('run-00000001');
    await admit('run-00000002', 'other@1');
    expect(await refusal(admit('run-00000003'))).toBe('quota_exceeded');

    const ref = { projectId: project.id, runId: 'run-00000001' };
    await ledger.claim(ref, 'w', 45_000);
    await ledger.settle(ref, 'w', {
      status: 'succeeded',
      usage: { units: 10, detail: {}, status: 'reported' },
    });
    await ledger.cancel(project.id, 'run-00000002');
    expect((await ledger.usage(project.id)).capabilities).toEqual({
      'c@1': { units: 10, runs: 1 },
    });
    expect(await refusal(admit('run-00000004'))).toBe('quota_exceeded');
    expect((await admit('run-00000005', 'other@1')).created).toBe(true);

    await directory.setStatus(project.id, 'suspended');
    expect(await refusal(admit('run-00000006', 'other@1'))).toBe('project_suspended');
  });

  it('lets a deployment replace the admission policy', async () => {
    const closed: IAdmissionPolicy = {
      check: async ({ capability }) => (capability === 'paid@1' ? 'No credit left' : undefined),
    };
    const { admit } = await setup({ admission: closed });
    expect((await admit('run-freeplan1')).created).toBe(true);
    await expect(admit('run-paidplan1', 'paid@1')).rejects.toThrow('No credit left');
  });

  it('claims a run once and fences settlement by owner', async () => {
    const { ledger, project, admit } = await setup();
    await admit('run-claimed1');
    const ref = { projectId: project.id, runId: 'run-claimed1' };
    expect((await ledger.claim(ref, 'a', 45_000))?.status).toBe('running');
    expect(await ledger.claim(ref, 'b', 45_000)).toBeUndefined();
    expect(await ledger.settle(ref, 'b', { status: 'succeeded' })).toBeUndefined();
    expect((await ledger.heartbeat(ref, 'a', 45_000))?.lease?.owner).toBe('a');
    expect((await ledger.settle(ref, 'a', { status: 'succeeded', result: 'ok' }))?.result).toBe(
      'ok',
    );
    expect(await refusal(ledger.claim(ref, '', 45_000))).toBe('invalid_request');
    expect(await refusal(ledger.claim(ref, 'a', -1))).toBe('invalid_request');
  });

  it('recovers lost queued runs and settles abandoned runs as interrupted', async () => {
    const { ledger, project, admit, advance } = await setup();
    await admit('run-lostqueue');
    await admit('run-abandoned');
    const abandoned = { projectId: project.id, runId: 'run-abandoned' };
    await ledger.claim(abandoned, 'dead', 45_000);
    advance(10_000);
    expect(await ledger.recover(10)).toEqual({ redispatch: [], interrupted: 0 });
    advance(60_000);
    const recovered = await ledger.recover(10);
    expect(recovered).toEqual({
      redispatch: [{ projectId: project.id, runId: 'run-lostqueue' }],
      interrupted: 1,
    });
    expect(await ledger.get(project.id, 'run-abandoned')).toMatchObject({
      status: 'failed',
      error: { code: 'interrupted' },
    });
  });

  it('logs every run once in order, with its usage on the finishing event', async () => {
    const { ledger, project, admit } = await setup();
    await admit('run-logged01');
    const ref = { projectId: project.id, runId: 'run-logged01' };
    await ledger.claim(ref, 'w', 45_000);
    await ledger.settle(ref, 'w', {
      status: 'succeeded',
      usage: { units: 3, detail: {}, status: 'reported' },
    });
    await admit('run-logged02');
    await ledger.cancel(project.id, 'run-logged02');
    const page = await ledger.readEvents(0, 100);
    expect(page.events.map((e) => [e.seq, e.type, e.runId, e.status])).toEqual([
      [1, 'run.admitted', 'run-logged01', 'queued'],
      [2, 'run.started', 'run-logged01', 'running'],
      [3, 'run.finished', 'run-logged01', 'succeeded'],
      [4, 'run.admitted', 'run-logged02', 'queued'],
      [5, 'run.finished', 'run-logged02', 'cancelled'],
    ]);
    expect(page.events[2]?.usage?.units).toBe(3);
    expect(await ledger.readEvents(page.next, 100)).toEqual({ events: [], next: 5 });
  });

  it('pages runs newest first with a cursor', async () => {
    const { ledger, project, admit, advance } = await setup({ limits: { maxConcurrentRuns: 10 } });
    for (const id of ['run-page0001', 'run-page0002', 'run-page0003']) {
      await admit(id);
      advance(1_000);
    }
    const first = await ledger.list(project.id, { limit: 2 });
    expect(first.runs.map((r) => r.id)).toEqual(['run-page0003', 'run-page0002']);
    const second = await ledger.list(project.id, { limit: 2, before: first.next ?? '' });
    expect(second.runs.map((r) => r.id)).toEqual(['run-page0001']);
    expect(second.next).toBeUndefined();
  });

  it('rolls a failed transaction back and keeps transactions isolated', async () => {
    const storage = make();
    await expect(
      storage.transaction(async (tx) => {
        await tx.putProject({
          id: 'p_rollback',
          name: 'x',
          status: 'active',
          limits: { maxConcurrentRuns: 1, dailyUnitLimit: 1 },
          createdAt: 'now',
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await storage.transaction((tx) => tx.listProjects())).toEqual([]);

    // Two read-modify-write transactions started together still count both increments.
    const bump = () =>
      storage.transaction(async (tx) => {
        const totals = await tx.getDay('p', '2026-12-06', 'c@1');
        await new Promise((resolve) => setTimeout(resolve, 5));
        await tx.putDay('p', '2026-12-06', 'c@1', { units: totals.units + 1, runs: totals.runs });
      });
    await Promise.all([bump(), bump(), bump()]);
    expect((await storage.transaction((tx) => tx.getDay('p', '2026-12-06', 'c@1'))).units).toBe(3);
  });
});

describe.each(STORAGES)('run listing cursor over %s storage', (_name, make) => {
  it('never skips runs created in the same millisecond across a page boundary', async () => {
    const storage = make();
    const clock = () => new Date('2026-12-06T10:00:00.000Z');
    const directory = new Directory(storage, clock);
    const ledger = new Ledger(storage, { clock });
    const project = await directory.createProject('same-instant', { maxConcurrentRuns: 10 });
    const ids = ['run-same0001', 'run-same0002', 'run-same0003', 'run-same0004', 'run-same0005'];
    for (const id of ids)
      await ledger.admit({
        projectId: project.id,
        runId: id,
        capability: 'c@1',
        request: {},
        requestDigest: id,
      });
    const seen: string[] = [];
    let before: string | undefined;
    do {
      const page = await ledger.list(project.id, { limit: 2, ...(before ? { before } : {}) });
      seen.push(...page.runs.map((r) => r.id));
      before = page.next;
    } while (before);
    expect(seen.sort()).toEqual(ids);
  });
});
