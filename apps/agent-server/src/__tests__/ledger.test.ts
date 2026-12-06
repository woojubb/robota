import { describe, expect, it } from 'vitest';

import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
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
  async function setup(limits?: { maxConcurrentRuns?: number; dailyUnitLimit?: number }) {
    let now = new Date('2026-12-06T10:00:00.000Z');
    const storage = make();
    const clock = () => now;
    const directory = new Directory(storage, clock);
    const ledger = new Ledger(storage, clock, { redispatchAfterMs: 30_000 });
    const project = await directory.createProject('p', limits);
    const admit = (id: string, digest = id) =>
      ledger.admit({
        projectId: project.id,
        runId: id,
        capability: 'c@1',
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

  it('resolves keys by secret and forgets revoked ones', async () => {
    const { directory, project } = await setup();
    const { key, secret } = await directory.issueKey(project.id, 'k');
    expect((await directory.resolveKey(secret))?.key.id).toBe(key.id);
    expect(await directory.resolveKey('rk_nope')).toBeUndefined();
    await directory.revokeKey(project.id, key.id);
    expect(await directory.resolveKey(secret)).toBeUndefined();
    expect(await refusal(directory.issueKey('p_missing', 'k'))).toBe('not_found');
  });

  it('admits idempotently and detects a changed request', async () => {
    const { admit } = await setup();
    expect((await admit('run-aaaaaaaa')).created).toBe(true);
    expect((await admit('run-aaaaaaaa')).created).toBe(false);
    expect(await refusal(admit('run-aaaaaaaa', 'other'))).toBe('run_conflict');
  });

  it('enforces concurrency and the daily limit, and refuses suspended projects', async () => {
    const { directory, ledger, project, admit } = await setup({
      maxConcurrentRuns: 2,
      dailyUnitLimit: 10,
    });
    await admit('run-00000001');
    await admit('run-00000002');
    expect(await refusal(admit('run-00000003'))).toBe('quota_exceeded');

    const ref = { projectId: project.id, runId: 'run-00000001' };
    await ledger.claim(ref, 'w', 45_000);
    await ledger.settle(ref, 'w', {
      status: 'succeeded',
      usage: { units: 10, detail: {}, status: 'reported' },
    });
    expect(await ledger.usage(project.id)).toEqual({ day: '2026-12-06', units: 10, runs: 1 });
    await ledger.cancel(project.id, 'run-00000002');
    expect(await refusal(admit('run-00000004'))).toBe('quota_exceeded');

    await directory.setStatus(project.id, 'suspended');
    expect(await refusal(admit('run-00000005'))).toBe('project_suspended');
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
    expect(recovered.interrupted).toBe(1);
    expect(recovered.redispatch).toEqual([{ projectId: project.id, runId: 'run-lostqueue' }]);
    const run = await ledger.get(project.id, 'run-abandoned');
    expect(run).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
    expect((await ledger.usage(project.id)).runs).toBe(1);
  });

  it('rolls a failed transaction back', async () => {
    const storage = make();
    const before = storage.transaction((tx) => tx.listProjects().length);
    expect(() =>
      storage.transaction((tx) => {
        tx.putProject({
          id: 'p_rollbackaaaaaaaa',
          name: 'x',
          status: 'active',
          limits: { maxConcurrentRuns: 1, dailyUnitLimit: 1 },
          createdAt: 'now',
        });
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(storage.transaction((tx) => tx.listProjects().length)).toBe(before);
  });
});
