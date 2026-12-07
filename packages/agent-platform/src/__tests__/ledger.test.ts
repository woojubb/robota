import { describe, expect, it } from 'vitest';

import { Directory } from '../application/directory.js';
import { deploymentRunCap } from '../application/admission.js';
import { Ledger } from '../application/ledger.js';
import type { IAdmissionPolicy } from '../application/ports.js';
import { DomainError } from '../kernel/errors.js';
import { STORAGES, sqliteStorage } from './storages.js';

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
      queueTimeoutMs: 300_000,
      actionTimeoutMs: 60_000,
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
      storage,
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
    expect(await ledger.recover(10)).toEqual({
      redispatch: [],
      interrupted: 0,
      expired: 0,
      abandoned: 0,
    });
    advance(60_000);
    const recovered = await ledger.recover(10);
    expect(recovered).toEqual({
      redispatch: [{ projectId: project.id, runId: 'run-lostqueue' }],
      interrupted: 1,
      expired: 0,
      abandoned: 0,
    });
    expect(await ledger.get(project.id, 'run-abandoned')).toMatchObject({
      status: 'failed',
      error: { code: 'interrupted' },
    });
  });

  it("caps the runs queued or running across every project, apart from each project's own limit", async () => {
    const { directory, ledger, project, admit } = await setup({
      limits: { maxConcurrentRuns: 5 },
      admission: deploymentRunCap(2),
    });
    const other = await directory.createProject('other', { maxConcurrentRuns: 5 });
    await admit('run-cap-0001');
    await ledger.admit({
      projectId: other.id,
      runId: 'run-cap-0002',
      capability: 'c@1',
      request: {},
      requestDigest: 'd2',
    });
    // Each project is far inside its own limit; the deployment is full.
    expect(await refusal(admit('run-cap-0003'))).toBe('quota_exceeded');
    const ref = { projectId: project.id, runId: 'run-cap-0001' };
    await ledger.claim(ref, 'w', 45_000);
    await ledger.settle(ref, 'w', { status: 'succeeded' });
    expect((await admit('run-cap-0003')).created).toBe(true);
    expect(() => deploymentRunCap(-1)).toThrow();
  });

  it('admits nothing with a cap of 0, while the runs it holds still finish', async () => {
    const { storage, project, admit } = await setup();
    await admit('run-held-0001');
    // The same records under a deployment redeployed with a cap of 0.
    const quiesced = new Ledger(storage, { admission: deploymentRunCap(0) });
    const submit = (runId: string) =>
      quiesced.admit({
        projectId: project.id,
        runId,
        capability: 'c@1',
        request: {},
        requestDigest: runId,
      });
    expect(await refusal(submit('run-quiet-0001'))).toBe('quota_exceeded');
    const ref = { projectId: project.id, runId: 'run-held-0001' };
    await quiesced.claim(ref, 'w', 45_000);
    await quiesced.settle(ref, 'w', { status: 'succeeded' });
    expect(await quiesced.get(project.id, 'run-held-0001')).toMatchObject({
      status: 'succeeded',
    });
  });

  it('fails a run no executor takes in time as unavailable, without counting it, and frees its slot', async () => {
    const { ledger, project, admit, advance } = await setup({ limits: { maxConcurrentRuns: 1 } });
    await admit('run-neverstarted');
    advance(299_000);
    expect((await ledger.recover(10)).redispatch).toHaveLength(1);
    advance(2_000);
    expect(await ledger.recover(10)).toEqual({
      redispatch: [],
      interrupted: 0,
      expired: 0,
      abandoned: 1,
    });
    expect(await ledger.get(project.id, 'run-neverstarted')).toMatchObject({
      status: 'failed',
      error: { code: 'unavailable' },
    });
    expect((await ledger.usage(project.id)).capabilities['c@1']).toBeUndefined();
    expect((await ledger.readEvents(0, 100)).events.at(-1)).toMatchObject({
      type: 'run.finished',
      status: 'failed',
    });
    // The project's one slot is free again.
    expect((await admit('run-nextone')).created).toBe(true);
  });

  it('refuses a queue timeout that would not outlast the redispatch delay', () => {
    expect(
      () => new Ledger(make(), { redispatchAfterMs: 60_000, queueTimeoutMs: 60_000 }),
    ).toThrow();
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
  describe('runs that wait for their caller', () => {
    const used = (units: number) => ({
      units,
      detail: { tokens: units },
      status: 'reported' as const,
    });
    const toolCall = { calls: [{ id: 'call_1', name: 'lookup', arguments: { q: 'x' } }] };

    async function waiting() {
      const ctx = await setup({ limits: { maxConcurrentRuns: 1, dailyUnitLimit: 1_000 } });
      await ctx.admit('run-agentic01');
      const ref = { projectId: ctx.project.id, runId: 'run-agentic01' };
      await ctx.ledger.claim(ref, 'w', 45_000);
      const run = await ctx.ledger.settle(ref, 'w', {
        status: 'requires_action',
        action: toolCall,
        state: { transcript: ['asked'] },
        usage: used(100),
      });
      return { ...ctx, ref, run };
    }

    it('waits with a public action, keeps its state private to the record, and meters the segment', async () => {
      const { ledger, project, run } = await waiting();
      expect(run).toMatchObject({
        status: 'requires_action',
        action: { request: toolCall },
        state: { transcript: ['asked'] },
        usage: { units: 100 },
      });
      expect(run?.action?.id).toMatch(/^act_/);
      expect(run?.lease).toBeUndefined();
      const usage = await ledger.usage(project.id);
      // Units are metered when the segment ends; the run is counted once, when it finishes.
      expect(usage.capabilities['c@1']).toEqual({ units: 100, runs: 0 });
    });

    it('does not hold a concurrency slot while it waits', async () => {
      const { admit } = await waiting();
      expect((await admit('run-another01')).created).toBe(true);
    });

    it('returns at once to a watcher while it waits', async () => {
      const { ledger, project } = await waiting();
      const started = Date.now();
      expect((await ledger.watch(project.id, 'run-agentic01', 20_000))?.status).toBe(
        'requires_action',
      );
      expect(Date.now() - started).toBeLessThan(1_000);
    });

    it('accepts one answer to the current action, then resumes with the state and answer', async () => {
      const { ledger, project, ref, run } = await waiting();
      const actionId = run?.action?.id ?? '';
      expect(await refusal(ledger.answer(project.id, ref.runId, 'act_other', {}))).toBe(
        'run_conflict',
      );
      const queued = await ledger.answer(project.id, ref.runId, actionId, { results: ['42'] });
      expect(queued).toMatchObject({ status: 'queued', answer: { results: ['42'] } });
      expect(queued?.action).toBeUndefined();
      expect(await refusal(ledger.answer(project.id, ref.runId, actionId, {}))).toBe(
        'run_conflict',
      );
      const resumed = await ledger.claim(ref, 'w2', 45_000);
      expect(resumed).toMatchObject({
        status: 'running',
        state: { transcript: ['asked'] },
        answer: { results: ['42'] },
      });
      const done = await ledger.settle(ref, 'w2', {
        status: 'succeeded',
        result: { output: 'done' },
        state: { transcript: ['asked', 'answered', 'done'] },
        usage: used(50),
      });
      expect(done).toMatchObject({
        status: 'succeeded',
        usage: { units: 150, detail: { tokens: 150 }, status: 'reported' },
        state: { transcript: ['asked', 'answered', 'done'] },
      });
      expect(done?.answer).toBeUndefined();
      expect((await ledger.usage(project.id)).capabilities['c@1']).toEqual({ units: 150, runs: 1 });
      const events = (await ledger.readEvents(0, 100)).events.map((e) => e.type);
      expect(events).toEqual([
        'run.admitted',
        'run.started',
        'run.waiting',
        'run.answered',
        'run.started',
        'run.finished',
      ]);
      expect((await ledger.readEvents(0, 100)).events.at(-1)?.usage?.units).toBe(150);
    });

    it('ages an answered run from its answer, and keeps its usage when no executor takes it', async () => {
      const { ledger, project, ref, run, advance } = await waiting();
      advance(50_000);
      await ledger.answer(project.id, ref.runId, run?.action?.id ?? '', { ok: true });
      // Queued again just now: not yet lost, however old the run is.
      expect((await ledger.recover(10)).redispatch).toEqual([]);
      advance(301_000);
      expect((await ledger.recover(10)).abandoned).toBe(1);
      const failed = await ledger.get(project.id, ref.runId);
      expect(failed).toMatchObject({
        status: 'failed',
        error: { code: 'unavailable' },
        usage: { units: 100 },
      });
      expect(failed?.state).toBeUndefined();
      expect((await ledger.usage(project.id)).capabilities['c@1']).toEqual({ units: 100, runs: 1 });
    });

    it('applies the project limits again before a resumed segment', async () => {
      const { ledger, project, ref, run, admit } = await waiting();
      await admit('run-busy0001');
      expect(await refusal(ledger.answer(project.id, ref.runId, run?.action?.id ?? '', {}))).toBe(
        'quota_exceeded',
      );
      expect((await ledger.get(project.id, ref.runId))?.status).toBe('requires_action');
    });

    it('expires an action nobody answered and refuses a late answer', async () => {
      const { ledger, project, ref, run, advance } = await waiting();
      advance(61_000);
      expect(await refusal(ledger.answer(project.id, ref.runId, run?.action?.id ?? '', {}))).toBe(
        'run_conflict',
      );
      expect(await ledger.recover(10)).toEqual({
        redispatch: [],
        interrupted: 0,
        expired: 1,
        abandoned: 0,
      });
      const expired = await ledger.get(project.id, ref.runId);
      expect(expired).toMatchObject({ status: 'failed', error: { code: 'expired' } });
      expect(expired?.state).toBeUndefined();
      expect((await ledger.usage(project.id)).capabilities['c@1']).toEqual({ units: 100, runs: 1 });
    });

    it('counts a run cancelled while queued again after an answer', async () => {
      const { ledger, project, ref, run } = await waiting();
      await ledger.answer(project.id, ref.runId, run?.action?.id ?? '', {});
      const cancelled = await ledger.cancel(project.id, ref.runId);
      expect(cancelled).toMatchObject({ status: 'cancelled', usage: { units: 100 } });
      expect((await ledger.usage(project.id)).capabilities['c@1']).toEqual({ units: 100, runs: 1 });
      expect((await ledger.readEvents(0, 100)).events.at(-1)).toMatchObject({
        type: 'run.finished',
        usage: { units: 100 },
      });
    });

    it('cancels a waiting run at once', async () => {
      const { ledger, project, ref } = await waiting();
      const cancelled = await ledger.cancel(project.id, ref.runId);
      expect(cancelled).toMatchObject({ status: 'cancelled', usage: { units: 100 } });
      expect(cancelled?.action).toBeUndefined();
      expect((await ledger.usage(project.id)).capabilities['c@1']).toEqual({ units: 100, runs: 1 });
    });

    it('ends cancelled when a cancel was requested during a segment that asked for an answer', async () => {
      const { ledger, project, admit } = await setup();
      await admit('run-cancelask');
      const ref = { projectId: project.id, runId: 'run-cancelask' };
      await ledger.claim(ref, 'w', 45_000);
      await ledger.cancel(project.id, ref.runId);
      const settled = await ledger.settle(ref, 'w', {
        status: 'requires_action',
        action: toolCall,
        state: {},
        usage: used(10),
      });
      expect(settled).toMatchObject({ status: 'cancelled', usage: { units: 10 } });
    });

    it('refuses a waiting settlement without an action or with an oversized state', async () => {
      const { ledger, project, admit } = await setup();
      await admit('run-badwait01');
      const ref = { projectId: project.id, runId: 'run-badwait01' };
      await ledger.claim(ref, 'w', 45_000);
      const bad = (settlement: unknown) =>
        refusal(ledger.settle(ref, 'w', settlement as Parameters<Ledger['settle']>[2]));
      expect(await bad({ status: 'requires_action', state: {} })).toBe('invalid_request');
      expect(
        await bad({ status: 'requires_action', action: {}, state: 'x'.repeat(600 * 1024) }),
      ).toBe('invalid_request');
    });
  });

  describe('progress', () => {
    it('appends steps for the lease owner only and wakes a watcher', async () => {
      const { ledger, project, admit } = await setup();
      await admit('run-progress1');
      const ref = { projectId: project.id, runId: 'run-progress1' };
      await ledger.claim(ref, 'w', 45_000);
      const watching = ledger.watch(project.id, ref.runId, 20_000);
      await ledger.progress(ref, 'w', [{ type: 'message', text: 'thinking' }]);
      expect((await watching)?.steps).toEqual([{ type: 'message', text: 'thinking' }]);
      expect(await ledger.progress(ref, 'intruder', [{ type: 'x' }])).toBeUndefined();
      await ledger.progress(ref, 'w', [{ type: 'tool_call' }, { type: 'tool_result' }]);
      expect((await ledger.get(project.id, ref.runId))?.steps).toHaveLength(3);
      expect(await refusal(ledger.progress(ref, 'w', []))).toBe('invalid_request');
      expect(await refusal(ledger.progress(ref, 'w', ['x'.repeat(40 * 1024)]))).toBe(
        'invalid_request',
      );
    });
  });

  describe('continuing an earlier run', () => {
    it('starts from the saved state of a succeeded run of the same capability', async () => {
      const { ledger, project, admit } = await setup();
      await admit('run-firstturn');
      const first = { projectId: project.id, runId: 'run-firstturn' };
      await ledger.claim(first, 'w', 45_000);
      await ledger.settle(first, 'w', {
        status: 'succeeded',
        result: 'hi',
        state: { transcript: ['hello', 'hi'] },
      });
      const next = await ledger.admit({
        projectId: project.id,
        runId: 'run-secondturn',
        capability: 'c@1',
        request: {},
        requestDigest: 'd2',
        previousRunId: 'run-firstturn',
      });
      expect(next.run).toMatchObject({
        previousRunId: 'run-firstturn',
        state: { transcript: ['hello', 'hi'] },
      });
    });

    it('refuses a run that is missing, of another capability, unfinished or without state', async () => {
      const { ledger, project, admit } = await setup({ limits: { maxConcurrentRuns: 10 } });
      await admit('run-unfinished');
      await admit('run-otherkind', 'd@1');
      await admit('run-nostate01');
      const plain = { projectId: project.id, runId: 'run-nostate01' };
      await ledger.claim(plain, 'w', 45_000);
      await ledger.settle(plain, 'w', { status: 'succeeded', result: 'x' });
      for (const previousRunId of [
        'run-missing01',
        'run-otherkind',
        'run-unfinished',
        'run-nostate01',
      ]) {
        expect(
          await refusal(
            ledger.admit({
              projectId: project.id,
              runId: `run-cont-${previousRunId.slice(4)}`,
              capability: 'c@1',
              request: {},
              requestDigest: previousRunId,
              previousRunId,
            }),
          ),
        ).toBe('invalid_request');
      }
    });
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

describe('a run queued by the previous version during a deploy', () => {
  it('is redispatched and timed out from its creation, since it has no queuedAt', async () => {
    let now = new Date('2026-12-06T10:00:00.000Z');
    const storage = sqliteStorage();
    const clock = () => now;
    const project = await new Directory(storage, clock).createProject('p');
    const ledger = new Ledger(storage, {
      clock,
      redispatchAfterMs: 30_000,
      queueTimeoutMs: 300_000,
    });
    const { queuedAt: _missing, ...legacy } = (
      await ledger.admit({
        projectId: project.id,
        runId: 'run-oldqueued',
        capability: 'c@1',
        request: {},
        requestDigest: 'd',
      })
    ).run;
    await storage.transaction((tx) => tx.putRun(legacy as never));
    now = new Date(now.getTime() + 60_000);
    expect((await ledger.recover(10)).redispatch).toEqual([
      { projectId: project.id, runId: 'run-oldqueued' },
    ]);
    now = new Date(now.getTime() + 300_000);
    expect((await ledger.recover(10)).abandoned).toBe(1);
  });
});
