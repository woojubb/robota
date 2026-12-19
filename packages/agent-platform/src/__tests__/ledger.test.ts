import { describe, expect, it } from 'vitest';

import { Directory } from '../application/directory.js';
import { deploymentRunCap, memberDailyCap } from '../application/admission.js';
import { Accounts } from '../application/accounts.js';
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
      check: async ({ capability }) =>
        capability === 'paid@1' ? { reason: 'credit', message: 'No credit left' } : undefined,
      allowance: async () => undefined,
    };
    const { admit } = await setup({ admission: closed });
    expect((await admit('run-freeplan1')).created).toBe(true);
    await expect(admit('run-paidplan1', 'paid@1')).rejects.toMatchObject({
      code: 'quota_exceeded',
      message: 'No credit left',
      detail: { reason: 'credit' },
    });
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
      dropped: 0,
    });
    advance(60_000);
    const recovered = await ledger.recover(10);
    expect(recovered).toEqual({
      redispatch: [{ projectId: project.id, runId: 'run-lostqueue' }],
      interrupted: 1,
      expired: 0,
      abandoned: 0,
      dropped: 0,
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
      dropped: 0,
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
        dropped: 0,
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

    it('only asks a running run to stop when it is cancelled, and finishes it once', async () => {
      const { ledger, project, admit, advance } = await setup();
      const types = async () => (await ledger.readEvents(0, 100)).events.map((e) => e.type);
      const ref = { projectId: project.id, runId: 'run-stopping1' };
      await admit(ref.runId);
      await ledger.claim(ref, 'w', 45_000);
      expect(await ledger.cancel(project.id, ref.runId)).toMatchObject({
        status: 'running',
        cancelRequested: true,
      });
      await ledger.cancel(project.id, ref.runId);
      expect((await ledger.usage(project.id)).capabilities['c@1']).toBeUndefined();
      expect(await types()).toEqual(['run.admitted', 'run.started']);
      expect((await ledger.heartbeat(ref, 'w', 45_000))?.cancelRequested).toBe(true);
      await ledger.settle(ref, 'w', { status: 'cancelled', usage: used(7) });
      expect((await ledger.usage(project.id)).capabilities['c@1']).toEqual({ units: 7, runs: 1 });
      expect(await types()).toEqual(['run.admitted', 'run.started', 'run.finished']);
      expect((await ledger.readEvents(0, 100)).events.at(-1)?.status).toBe('cancelled');

      // One whose executor vanished before it could stop is finished by recovery, also once.
      const lost = { projectId: project.id, runId: 'run-stopping2' };
      await admit(lost.runId);
      await ledger.claim(lost, 'gone', 45_000);
      await ledger.cancel(project.id, lost.runId);
      advance(60_000);
      expect((await ledger.recover(10)).interrupted).toBe(1);
      const ended = await ledger.get(project.id, lost.runId);
      expect(ended?.status).toBe('cancelled');
      expect(ended?.error).toBeUndefined();
      expect((await ledger.usage(project.id)).capabilities['c@1']).toEqual({ units: 7, runs: 2 });
      expect((await types()).filter((type) => type === 'run.finished')).toHaveLength(2);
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

const REPORTED = (units: number) => ({ units, detail: {}, status: 'reported' as const });

describe.each(STORAGES)('removing projects and accounts over %s storage', (_name, make) => {
  async function world() {
    let now = new Date('2026-12-06T10:00:00.000Z');
    const storage = make();
    const clock = () => now;
    const removed: string[] = [];
    const directory = new Directory(storage, clock, { onProjectRemoved: (id) => removed.push(id) });
    const ledger = new Ledger(storage, { clock });
    const accounts = new Accounts(storage, clock, { onProjectRemoved: (id) => removed.push(id) });
    const finish = async (projectId: string, runId: string, units: number) => {
      const ref = { projectId, runId };
      await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: runId });
      await ledger.claim(ref, 'w', 45_000);
      await ledger.settle(ref, 'w', { status: 'succeeded', usage: REPORTED(units) });
    };
    return {
      storage,
      directory,
      ledger,
      accounts,
      removed,
      finish,
      advance: (ms: number) => (now = new Date(now.getTime() + ms)),
    };
  }

  it('deletes a project with everything it holds and nothing of another, keeping the event log', async () => {
    const { storage, directory, ledger, removed, finish } = await world();
    const gone = await directory.createProject('gone');
    const kept = await directory.createProject('kept');
    for (const project of [gone, kept]) {
      await directory.issueKey(project.id, 'k');
      await directory.putConnection(project.id, 'svc', { kind: 'demo', config: {} });
      await finish(project.id, 'run-delete-01', 7);
      await storage.transaction((tx) =>
        tx.putWebhook({
          projectId: project.id,
          url: 'https://r.example',
          events: [],
          sealedSecret: 's',
          after: 0,
          failures: 0,
          createdAt: 'a',
          updatedAt: 'a',
        }),
      );
    }
    const events = (await ledger.readEvents(0, 100)).events.length;
    await directory.removeProject(gone.id);
    expect(removed).toEqual([gone.id]);
    await storage.transaction(async (tx) => {
      expect(await tx.getProject(gone.id)).toBeUndefined();
      expect(await tx.listKeys(gone.id)).toEqual([]);
      expect(await tx.listConnections(gone.id)).toEqual([]);
      expect(await tx.getWebhook(gone.id)).toBeUndefined();
      expect(await tx.getRun(gone.id, 'run-delete-01')).toBeUndefined();
      expect(await tx.listDay(gone.id, '2026-12-06')).toEqual({});
      expect(await tx.getProject(kept.id)).toBeDefined();
      expect(await tx.listKeys(kept.id)).toHaveLength(1);
      expect(await tx.listConnections(kept.id)).toHaveLength(1);
      expect(await tx.getWebhook(kept.id)).toBeDefined();
      expect(await tx.getRun(kept.id, 'run-delete-01')).toBeDefined();
      expect(await tx.listDay(kept.id, '2026-12-06')).toEqual({ 'c@1': { units: 7, runs: 1 } });
    });
    expect((await ledger.readEvents(0, 100)).events).toHaveLength(events);
    expect(await refusal(directory.removeProject(gone.id))).toBe('not_found');
  });

  it('refuses to delete a project or an account while a run works, then deletes once it is metered', async () => {
    const { storage, directory, ledger, accounts } = await world();
    const ada = await accounts.create('ada@example.com', 'correct horse battery');
    const quiet = await accounts.create('quiet@example.com', 'correct horse battery');
    const project = await directory.createProject('mine', { maxConcurrentRuns: 5 }, ada.id);
    const waiting = await directory.createProject('waiting', { maxConcurrentRuns: 5 }, quiet.id);
    const ref = { projectId: project.id, runId: 'run-working-01' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'a' });
    await ledger.claim(ref, 'w', 45_000);
    expect(await refusal(directory.removeProject(project.id))).toBe('run_conflict');
    expect(await refusal(accounts.remove(ada.id))).toBe('run_conflict');
    expect(await refusal(accounts.remove(ada.id, 'correct horse battery'))).toBe('run_conflict');
    expect(await storage.transaction((tx) => tx.getProject(project.id))).toBeDefined();
    expect(await accounts.get(ada.id)).toBeDefined();
    await ledger.settle(ref, 'w', { status: 'succeeded', usage: REPORTED(8) });
    const sum = () => storage.transaction((tx) => tx.sumOwnedDay('2026-12-06', 'c@1'));
    expect(await sum()).toBe(8);
    await directory.removeProject(project.id);
    await accounts.remove(ada.id);
    expect(await sum()).toBe(8);
    // A waiting run is already metered and holds no executor, so it does not block either.
    const askRef = { projectId: waiting.id, runId: 'run-waiting-01' };
    await ledger.admit({ ...askRef, capability: 'c@1', request: {}, requestDigest: 'b' });
    await ledger.claim(askRef, 'w', 45_000);
    await ledger.settle(askRef, 'w', {
      status: 'requires_action',
      action: { request: {} },
      state: {},
      usage: REPORTED(2),
    });
    await accounts.remove(quiet.id);
    expect(await sum()).toBe(10);
  });

  it('counts only admins who can sign in when keeping the last one', async () => {
    const { storage, accounts } = await world();
    const first = await accounts.create('one@example.com', 'correct horse battery');
    const second = await accounts.create('two@example.com', 'correct horse battery');
    await accounts.setRole(first.id, 'admin');
    await accounts.setRole(second.id, 'admin');
    await storage.transaction(async (tx) => {
      const stored = await tx.getAccount(second.id);
      await tx.putAccount({ ...stored!, status: 'disabled' });
    });
    // The other admin cannot sign in, so the first is the last one that can.
    expect(await refusal(accounts.remove(first.id))).toBe('invalid_request');
    await accounts.remove(second.id);
  });

  it('gives the notice that an address has an account an allowance apart from links', async () => {
    const { accounts, advance } = await world();
    await accounts.create('ada@example.com', 'correct horse battery');
    expect(await accounts.claimMail('ada@example.com', 'signup')).toMatchObject({
      status: 'active',
    });
    advance(61_000);
    expect(await accounts.claimMail('ada@example.com', 'signup')).toBeUndefined();
    // The links the owner needs are untouched by any number of notices.
    expect(await accounts.claimMail('ada@example.com')).toBeDefined();
    advance(86_400_000);
    expect(await accounts.claimMail('ada@example.com', 'signup')).toBeDefined();
    // An unconfirmed address is answered with a link, from the allowance of links.
    await accounts.enroll('new@example.com');
    expect(await accounts.claimMail('new@example.com', 'signup')).toMatchObject({
      status: 'unconfirmed',
    });
    expect(await accounts.claimMail('new@example.com')).toBeUndefined();
  });

  it('ends a watch on a removed project as not found instead of waiting it out', async () => {
    const { directory, ledger } = await world();
    const project = await directory.createProject('watched');
    await ledger.admit({
      projectId: project.id,
      runId: 'run-watched-01',
      capability: 'c@1',
      request: {},
      requestDigest: 'd',
    });
    const started = Date.now();
    const watching = ledger.watch(project.id, 'run-watched-01', 20_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await directory.removeProject(project.id);
    ledger.projectRemoved(project.id);
    expect(await watching).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('removes an account with its projects, keeps the last admin, and checks the password', async () => {
    const { storage, directory, accounts, removed } = await world();
    const ada = await accounts.create('ada@example.com', 'correct horse battery');
    const bob = await accounts.create('bob@example.com', 'correct horse battery');
    const mine = await directory.createProject('mine', undefined, ada.id);
    const bobs = await directory.createProject('bobs', undefined, bob.id);
    await accounts.setRole(ada.id, 'admin');
    expect(await refusal(accounts.remove(ada.id))).toBe('invalid_request');
    expect(await refusal(accounts.remove(bob.id, 'wrong password'))).toBe('forbidden');
    expect(await refusal(accounts.remove('a_nobodynobodynobod'))).toBe('not_found');
    expect(await refusal(accounts.remove('a_nobodynobodynobod', 'whatever it is'))).toBe(
      'forbidden',
    );
    await accounts.remove(bob.id, 'correct horse battery');
    expect(removed).toEqual([bobs.id]);
    expect(await accounts.get(bob.id)).toBeUndefined();
    expect(await storage.transaction((tx) => tx.getProject(bobs.id))).toBeUndefined();
    expect(await storage.transaction((tx) => tx.getProject(mine.id))).toBeDefined();
    // A second admin lets the first go.
    const cy = await accounts.create('cy@example.com', 'correct horse battery');
    await accounts.setRole(cy.id, 'admin');
    await accounts.remove(ada.id);
    expect(await storage.transaction((tx) => tx.getProject(mine.id))).toBeUndefined();
  });

  it('enrolls an address without a password, and a repeat changes only its clock', async () => {
    const { storage, accounts, advance } = await world();
    await accounts.enroll(' Ada@Example.com ');
    const [first] = await storage.transaction((tx) => tx.listAccounts());
    expect(first).toMatchObject({
      email: 'ada@example.com',
      status: 'unconfirmed',
      sessionVersion: 1,
    });
    expect(first?.password).toBeUndefined();
    advance(3_600_000);
    await accounts.enroll('ada@example.com');
    const [again] = await storage.transaction((tx) => tx.listAccounts());
    expect(again?.id).toBe(first?.id);
    expect(again?.sessionVersion).toBe(1);
    expect(again?.createdAt > (first?.createdAt ?? '')).toBe(true);
    // No password was ever chosen, so no password opens it.
    expect(await accounts.verify('ada@example.com', '')).toBeUndefined();
    expect(await accounts.verify('ada@example.com', 'correct horse battery')).toBeUndefined();
    expect(await refusal(accounts.enroll('not an address'))).toBe('invalid_request');
    // Active and disabled addresses are left as they are, and the answer is the same.
    const active = await accounts.create('bob@example.com', 'correct horse battery');
    await accounts.enroll('bob@example.com');
    expect(await accounts.verify('bob@example.com', 'correct horse battery')).toMatchObject({
      id: active.id,
      status: 'active',
    });
    expect(await refusal(accounts.signUp('bob@example.com', 'other horse battery'))).toBe(
      'invalid_request',
    );
    const closed = new Accounts(storage, undefined, { signUp: false });
    expect(await refusal(closed.enroll('new@example.com'))).toBe('forbidden');
  });

  it('confirms with the password the owner chooses, once, and keeps the link on a refused password', async () => {
    const { accounts } = await world();
    await accounts.enroll('ada@example.com');
    const claimed = await accounts.claimMail('ADA@example.com');
    expect(claimed).toMatchObject({ status: 'unconfirmed' });
    const { id, sessionVersion } = claimed!;
    expect(await accounts.claimMail('ada@example.com')).toBeUndefined();
    expect(await refusal(accounts.confirm(id, sessionVersion, 'short'))).toBe('invalid_request');
    expect(await accounts.confirm(id, sessionVersion + 1, 'correct horse battery')).toBeUndefined();
    expect(await accounts.confirm(id, sessionVersion, 'correct horse battery')).toMatchObject({
      status: 'active',
      sessionVersion: sessionVersion + 1,
    });
    expect(await accounts.confirm(id, sessionVersion, 'another horse battery')).toBeUndefined();
    expect(await accounts.verify('ada@example.com', 'correct horse battery')).toBeDefined();
    expect(await accounts.claimMail('nobody@example.com')).toBeUndefined();
  });

  it("takes an unconfirmed address over for an operator, with the operator's password", async () => {
    const { accounts } = await world();
    await accounts.enroll('cy@example.com');
    const taken = await accounts.create('cy@example.com', 'operator chosen pw');
    expect(taken).toMatchObject({ status: 'active', sessionVersion: 2 });
    expect(await accounts.verify('cy@example.com', 'operator chosen pw')).toBeDefined();
  });

  it('drops addresses nobody confirmed', async () => {
    const { accounts, advance } = await world();
    await accounts.enroll('ada@example.com');
    advance(8 * 86_400_000);
    // A repeated sign-up renews the clock, so the address is not dropped from under its owner.
    await accounts.enroll('ada@example.com');
    expect(await accounts.dropUnconfirmed('2026-12-10T00:00:00.000Z')).toBe(0);
    expect(await accounts.dropUnconfirmed('2027-01-01T00:00:00.000Z')).toBe(1);
    expect(await accounts.claimMail('ada@example.com')).toBeUndefined();
  });

  it('resets a password only at the version a link names, finishing an unconfirmed account, never a disabled one', async () => {
    const { storage, accounts } = await world();
    await accounts.enroll('ada@example.com');
    const { id, sessionVersion } = (await accounts.claimMail('ada@example.com'))!;
    expect(await accounts.resetPassword(id, 9, 'another horse battery')).toBeUndefined();
    const reset = await accounts.resetPassword(id, sessionVersion, 'another horse battery');
    expect(reset).toMatchObject({ status: 'active', sessionVersion: sessionVersion + 1 });
    expect(await accounts.resetPassword(id, sessionVersion, 'third horse battery')).toBeUndefined();
    expect(await refusal(accounts.resetPassword(id, 2, 'short'))).toBe('invalid_request');
    await storage.transaction(async (tx) => {
      const stored = await tx.getAccount(id);
      await tx.putAccount({ ...stored!, status: 'disabled' });
    });
    expect(await accounts.resetPassword(id, 2, 'third horse battery')).toBeUndefined();
    expect(await accounts.verify('ada@example.com', 'another horse battery')).toBeUndefined();
    expect(await accounts.claimMail('ada@example.com')).toBeUndefined();
  });

  it('shares one daily ceiling over member projects, and only member projects', async () => {
    const { storage, directory, accounts, finish } = await world();
    const sum = (capability = 'c@1') =>
      storage.transaction((tx) => tx.sumOwnedDay('2026-12-06', capability));
    const ada = await accounts.create('ada@example.com', 'correct horse battery');
    const mine = await directory.createProject('mine', { maxConcurrentRuns: 5 }, ada.id);
    const second = await directory.createProject('second', { maxConcurrentRuns: 5 }, ada.id);
    const bob = await accounts.create('bob@example.com', 'correct horse battery');
    const bobs = await directory.createProject('bobs', { maxConcurrentRuns: 5 }, bob.id);
    const operated = await directory.createProject('operated', { maxConcurrentRuns: 5 });
    await finish(mine.id, 'run-cap-owned1', 4);
    await finish(operated.id, 'run-cap-oper01', 100);
    expect(await sum()).toBe(4);
    expect(await sum('other@1')).toBe(0);
    const capped = new Ledger(storage, {
      clock: () => new Date('2026-12-06T10:00:00.000Z'),
      admission: memberDailyCap(10),
    });
    const submit = (projectId: string, runId: string, capability = 'c@1') =>
      capped.admit({ projectId, runId, capability, request: {}, requestDigest: runId });
    expect((await submit(second.id, 'run-cap-owned2')).created).toBe(true);
    await finish(second.id, 'run-cap-owned3', 6);
    expect(await sum()).toBe(10);
    // Every member's project is refused, whichever project spent it; the operator's is not.
    expect(await refusal(submit(bobs.id, 'run-cap-bobs01'))).toBe('quota_exceeded');
    expect(await refusal(submit(mine.id, 'run-cap-owned4'))).toBe('quota_exceeded');
    expect((await submit(operated.id, 'run-cap-oper02')).created).toBe(true);
    await expect(submit(bobs.id, 'run-cap-bobs02')).rejects.toThrow(
      'The free capacity shared by everyone is used up for today; it resets at 00:00 UTC',
    );
    // Another capability is counted apart.
    expect((await submit(bobs.id, 'run-cap-other1', 'other@1')).created).toBe(true);
  });

  it('counts a member on the account, so deleting a project or an account frees nothing', async () => {
    const { storage, directory, accounts, finish } = await world();
    const sum = () => storage.transaction((tx) => tx.sumOwnedDay('2026-12-06', 'c@1'));
    const ada = await accounts.create('ada@example.com', 'correct horse battery');
    const bob = await accounts.create('bob@example.com', 'correct horse battery');
    const first = await directory.createProject('first', { maxConcurrentRuns: 5 }, ada.id);
    const bobs = await directory.createProject('bobs', { maxConcurrentRuns: 5 }, bob.id);
    const operated = await directory.createProject('operated', { maxConcurrentRuns: 5 });
    await finish(first.id, 'run-keep-0001', 4);
    await finish(bobs.id, 'run-keep-0002', 3);
    await finish(operated.id, 'run-keep-0003', 50);
    expect(await sum()).toBe(7);
    await directory.removeProject(first.id);
    expect(await sum()).toBe(7);
    // A recreated project starts empty, and the account's use is still counted.
    const again = await directory.createProject('first', { maxConcurrentRuns: 5 }, ada.id);
    await finish(again.id, 'run-keep-0004', 2);
    expect(await sum()).toBe(9);
    await accounts.remove(ada.id);
    await accounts.remove(bob.id, 'correct horse battery');
    expect(await sum()).toBe(9);
    // The rows are no part of any project's usage.
    expect(await storage.transaction((tx) => tx.listDay(operated.id, '2026-12-06'))).toEqual({
      'c@1': { units: 50, runs: 1 },
    });
    const capped = new Ledger(storage, {
      clock: () => new Date('2026-12-06T10:00:00.000Z'),
      admission: memberDailyCap(9),
    });
    const carol = await accounts.create('carol@example.com', 'correct horse battery');
    const hers = await directory.createProject('hers', { maxConcurrentRuns: 5 }, carol.id);
    expect(
      await refusal(
        capped.admit({
          projectId: hers.id,
          runId: 'run-keep-0005',
          capability: 'c@1',
          request: {},
          requestDigest: 'x',
        }),
      ),
    ).toBe('quota_exceeded');
  });

  it('caps each account over all its projects, and leaves operator projects alone', async () => {
    const { storage, directory, accounts, finish } = await world();
    const ada = await accounts.create('ada@example.com', 'correct horse battery');
    const bob = await accounts.create('bob@example.com', 'correct horse battery');
    const one = await directory.createProject('one', { maxConcurrentRuns: 5 }, ada.id);
    const two = await directory.createProject('two', { maxConcurrentRuns: 5 }, ada.id);
    const bobs = await directory.createProject('bobs', { maxConcurrentRuns: 5 }, bob.id);
    const operated = await directory.createProject('operated', { maxConcurrentRuns: 5 });
    await finish(one.id, 'run-acct-0001', 6);
    await finish(operated.id, 'run-acct-0002', 500);
    const capped = new Ledger(storage, {
      clock: () => new Date('2026-12-06T10:00:00.000Z'),
      admission: memberDailyCap(1_000, { perAccount: 10 }),
    });
    const submit = (projectId: string, runId: string) =>
      capped.admit({ projectId, runId, capability: 'c@1', request: {}, requestDigest: runId });
    expect((await submit(two.id, 'run-acct-0003')).created).toBe(true);
    await finish(two.id, 'run-acct-0004', 4);
    // The two projects of one owner share the owner's allowance.
    await expect(submit(one.id, 'run-acct-0005')).rejects.toThrow(
      'Your account used its free units for today; they reset at 00:00 UTC',
    );
    expect(await refusal(submit(two.id, 'run-acct-0006'))).toBe('quota_exceeded');
    expect((await submit(bobs.id, 'run-acct-0007')).created).toBe(true);
    expect((await submit(operated.id, 'run-acct-0008')).created).toBe(true);
    expect(() => memberDailyCap(5, { perAccount: -1 })).toThrow();
    expect(() => memberDailyCap(5, { perAccount: 0.5 })).toThrow();
  });

  it('drops unconfirmed accounts in bounded batches, by the time of the latest sign-up', async () => {
    const { storage, accounts } = await world();
    const stored = (id: string, createdAt: string, status: 'unconfirmed' | 'active') => ({
      id,
      email: `${id}@example.com`,
      role: 'member' as const,
      status,
      createdAt,
      password: { hash: 'h', salt: 's', iterations: 1 },
      sessionVersion: 1,
    });
    await storage.transaction(async (tx) => {
      for (let i = 0; i < 201; i += 1)
        await tx.putAccount(stored(`a_stale${i}`, '2026-11-01T00:00:00.000Z', 'unconfirmed'));
      await tx.putAccount(stored('a_fresh', '2026-12-05T00:00:00.000Z', 'unconfirmed'));
      await tx.putAccount(stored('a_activeold', '2026-11-01T00:00:00.000Z', 'active'));
    });
    const bound = '2026-12-01T00:00:00.000Z';
    expect(await accounts.dropUnconfirmed(bound)).toBe(200);
    expect(await accounts.dropUnconfirmed(bound)).toBe(1);
    expect(await accounts.dropUnconfirmed(bound)).toBe(0);
    expect((await accounts.list()).map((account) => account.id).sort()).toEqual([
      'a_activeold',
      'a_fresh',
    ]);
  });

  it('composes the member ceiling with the deployment cap in either order, and 0 admits no member', async () => {
    const { storage, directory, accounts } = await world();
    const ada = await accounts.create('ada@example.com', 'correct horse battery');
    const member = await directory.createProject('m', { maxConcurrentRuns: 5 }, ada.id);
    const operated = await directory.createProject('o', { maxConcurrentRuns: 5 });
    const clock = () => new Date('2026-12-06T10:00:00.000Z');
    const attempt = (admission: IAdmissionPolicy, projectId: string, runId: string) =>
      new Ledger(storage, { clock, admission }).admit({
        projectId,
        runId,
        capability: 'c@1',
        request: {},
        requestDigest: runId,
      });
    for (const [id, policy] of [
      ['outer-cap', deploymentRunCap(1, memberDailyCap(100))],
      ['outer-member', memberDailyCap(100, { policy: deploymentRunCap(1) })],
    ] as const) {
      expect((await attempt(policy, operated.id, `run-${id}-a`)).created).toBe(true);
      // The deployment is full for everyone, whichever policy wraps the other.
      expect(await refusal(attempt(policy, member.id, `run-${id}-b`))).toBe('quota_exceeded');
      expect(await refusal(attempt(policy, operated.id, `run-${id}-c`))).toBe('quota_exceeded');
      await storage.transaction(async (tx) => {
        const run = await tx.getRun(operated.id, `run-${id}-a`);
        await tx.putRun({ ...run!, status: 'cancelled', finishedAt: 'x' });
      });
    }
    expect(await refusal(attempt(memberDailyCap(0), member.id, 'run-zero-0001'))).toBe(
      'quota_exceeded',
    );
    expect((await attempt(memberDailyCap(0), operated.id, 'run-zero-0002')).created).toBe(true);
    expect(() => memberDailyCap(-1)).toThrow();
    expect(() => memberDailyCap(1.5)).toThrow();
  });

  it('deletes only finished runs past the retention, oldest first, and keeps usage and events', async () => {
    const storage = make();
    let now = new Date('2026-12-01T10:00:00.000Z');
    const clock = () => now;
    const directory = new Directory(storage, clock);
    const ledger = new Ledger(storage, {
      clock,
      runRetentionDays: 3,
      queueTimeoutMs: 10 * 86_400_000,
    });
    const project = await directory.createProject('p', { maxConcurrentRuns: 10 });
    const ref = (runId: string) => ({ projectId: project.id, runId });
    const admit = (runId: string, previousRunId?: string) =>
      ledger.admit({
        ...ref(runId),
        capability: 'c@1',
        request: {},
        requestDigest: runId,
        ...(previousRunId ? { previousRunId } : {}),
      });
    await admit('run-old-done1');
    await ledger.claim(ref('run-old-done1'), 'w', 3_600_000);
    await ledger.settle(ref('run-old-done1'), 'w', {
      status: 'succeeded',
      usage: REPORTED(5),
      state: { total: 1 },
    });
    await admit('run-old-cancel');
    await ledger.cancel(project.id, 'run-old-cancel');
    await admit('run-old-queued');
    await admit('run-old-running');
    await admit('run-old-waiting');
    now = new Date('2026-12-03T10:00:00.000Z');
    await admit('run-recent-1');
    await ledger.cancel(project.id, 'run-recent-1');
    now = new Date('2026-12-04T10:00:00.000Z');
    await ledger.claim(ref('run-old-running'), 'w2', 3_600_000);
    await ledger.claim(ref('run-old-waiting'), 'w3', 3_600_000);
    await ledger.settle(ref('run-old-waiting'), 'w3', {
      status: 'requires_action',
      action: { request: {} },
      state: {},
      usage: REPORTED(1),
    });
    now = new Date('2026-12-04T10:10:00.000Z');
    const events = (await ledger.readEvents(0, 100)).events.length;
    const swept = await ledger.recover(10);
    expect(swept.dropped).toBe(2);
    const left = async (runId: string) => (await ledger.get(project.id, runId))?.status;
    expect(await left('run-old-done1')).toBeUndefined();
    expect(await left('run-old-cancel')).toBeUndefined();
    expect(await left('run-old-queued')).toBe('queued');
    expect(await left('run-old-running')).toBe('running');
    expect(await left('run-old-waiting')).toBe('requires_action');
    expect(await left('run-recent-1')).toBe('cancelled');
    // Usage of the day the dropped run finished on stays.
    expect(await storage.transaction((tx) => tx.getDay(project.id, '2026-12-01', 'c@1'))).toEqual({
      units: 5,
      runs: 1,
    });
    expect((await ledger.readEvents(0, 100)).events.length).toBeGreaterThanOrEqual(events);
    expect((await ledger.recover(10)).dropped).toBe(0);
    // A dropped run is as unknown as one that never was, and its id starts a new run.
    expect(await refusal(admit('run-next-0001', 'run-old-done1'))).toBe('invalid_request');
    expect((await admit('run-old-done1')).created).toBe(true);
    expect(() => new Ledger(storage, { runRetentionDays: 0 })).toThrow();
  });
});
