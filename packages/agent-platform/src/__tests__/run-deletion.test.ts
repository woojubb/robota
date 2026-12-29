import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { SqliteStorage, type TSqlValue } from '../adapters/storage/sqlite.js';
import { Directory } from '../application/directory.js';
import { CapabilityRegistry } from '../application/capabilities/registry.js';
import { Ledger } from '../application/ledger.js';
import { RunService } from '../application/run-service.js';
import { PlatformApiError } from '../client/client.js';
import { DomainError } from '../kernel/errors.js';
import type { ISettlement } from '../domain/run.js';
import { startHarness } from './helpers.js';
import { STORAGES } from './storages.js';
import { holdTimers } from './timers.js';
import { CONFIRMED_ADD, TEXT_ECHO, confirmedAddBinding, textEcho, textEchoBinding } from './toy.js';

const ANN = 'u_ann';
const BEN = 'u_ben';
const NOTHING = { deleted: 0, stopping: 0, more: false };
const GONE = { deleted: 1, stopping: 0, more: false };
const STOPPING = { deleted: 0, stopping: 1, more: false };
const used = (units: number) => ({ units, detail: {}, status: 'reported' as const });
const ASKS: ISettlement = { status: 'requires_action', action: {}, state: {}, usage: used(1) };

describe.each(STORAGES)('deleting runs over %s storage', (_name, make) => {
  async function world() {
    let now = new Date('2026-12-06T10:00:00.000Z');
    const storage = make();
    const directory = new Directory(storage, () => now);
    const ledger = new Ledger(storage, { clock: () => now });
    const { id } = await directory.createProject('p', { maxConcurrentRuns: 64 });
    const admit = (runId: string, endUserId?: string) =>
      ledger.admit({
        projectId: id,
        runId,
        capability: 'c@1',
        request: {},
        requestDigest: runId,
        ...(endUserId !== undefined ? { endUserId } : {}),
      });
    const ref = (runId: string) => ({ projectId: id, runId });
    /** A run an executor holds. */
    const working = async (runId: string, endUserId?: string) => {
      await admit(runId, endUserId);
      await ledger.claim(ref(runId), 'w', 45_000);
    };
    const settled = async (runId: string, settlement: ISettlement, endUserId?: string) => {
      await working(runId, endUserId);
      await ledger.settle(ref(runId), 'w', settlement);
    };
    return {
      directory,
      ledger,
      id,
      ref,
      admit,
      working,
      settled,
      get: (runId: string) => ledger.get(id, runId),
      today: async () => (await ledger.usage(id)).capabilities['c@1'],
      logged: async (runId: string) =>
        (await ledger.readEvents(0, 100)).events
          .filter((event) => event.runId === runId)
          .map((event) => [event.type, event.status, event.usage?.units]),
      at: (iso: string) => (now = new Date(iso)),
    };
  }

  it('takes a finished run away at once, and leaves what it used and its events', async () => {
    const { ledger, id, settled, get, today, logged } = await world();
    for (const status of ['succeeded', 'failed', 'cancelled'] as const) {
      const runId = `run-done-${status}`;
      await settled(runId, { status, usage: used(5) });
      const events = await logged(runId);
      expect(await ledger.discard(id, runId)).toEqual(GONE);
      expect(await get(runId)).toBeUndefined();
      expect(await logged(runId)).toEqual(events);
    }
    expect(await today()).toEqual({ units: 15, runs: 3 });
  });

  it('ends a queued or waiting run as a cancel does, and takes it away with that', async () => {
    const { ledger, id, admit, settled, get, today, logged } = await world();
    await admit('run-queued-001');
    expect(await ledger.discard(id, 'run-queued-001')).toEqual(GONE);
    expect(await logged('run-queued-001')).toEqual([
      ['run.admitted', 'queued', undefined],
      ['run.finished', 'cancelled', undefined],
    ]);
    expect(await today()).toBeUndefined();
    await settled('run-waiting-01', ASKS);
    expect(await ledger.discard(id, 'run-waiting-01')).toEqual(GONE);
    expect((await logged('run-waiting-01')).at(-1)).toEqual(['run.finished', 'cancelled', 1]);
    expect(await today()).toEqual({ units: 1, runs: 1 });
    for (const runId of ['run-queued-001', 'run-waiting-01'])
      expect(await get(runId)).toBeUndefined();
  });

  it('asks a working run to stop, and takes it away when its segment ends, however it ends', async () => {
    const { ledger, id, ref, working, get, today, logged } = await world();
    for (const [i, settlement] of [
      { status: 'succeeded' as const, result: 'ok', state: {}, usage: used(1) },
      { status: 'cancelled' as const, usage: used(1) },
      ASKS,
    ].entries()) {
      const runId = `run-working-${i}`;
      await working(runId);
      expect(await ledger.discard(id, runId)).toEqual(STOPPING);
      expect(await ledger.discard(id, runId)).toEqual(STOPPING);
      expect(await get(runId)).toMatchObject({ status: 'running' });
      expect((await ledger.heartbeat(ref(runId), 'w', 45_000))?.cancelRequested).toBe(true);
      await ledger.settle(ref(runId), 'w', settlement);
      expect(await get(runId)).toBeUndefined();
      // The outcome once more, as a worker sends it that did not hear of the first.
      expect(await ledger.settle(ref(runId), 'w', settlement)).toBeUndefined();
      expect(await logged(runId)).toEqual([
        ['run.admitted', 'queued', undefined],
        ['run.started', 'running', undefined],
        ['run.finished', 'cancelled', 1],
      ]);
    }
    expect(await today()).toEqual({ units: 3, runs: 3 });
    expect(await ledger.discard(id, 'run-working-0')).toEqual(NOTHING);
  });

  it('takes it away as well when its executor vanished, and counts what that noted', async () => {
    const { ledger, id, ref, working, get, today, logged, at } = await world();
    await working('run-lost-0001');
    await ledger.spending(ref('run-lost-0001'), 'w', used(9));
    expect(await ledger.discard(id, 'run-lost-0001')).toEqual(STOPPING);
    at('2026-12-06T10:05:00.000Z');
    expect((await ledger.recover(10)).interrupted).toBe(1);
    expect(await get('run-lost-0001')).toBeUndefined();
    expect(await today()).toEqual({ units: 9, runs: 1 });
    expect((await logged('run-lost-0001')).at(-1)).toEqual(['run.finished', 'cancelled', 9]);
    expect(await ledger.settle(ref('run-lost-0001'), 'w', { status: 'succeeded' })).toBeUndefined();
    expect(await today()).toEqual({ units: 9, runs: 1 });
  });

  it('starts nothing for a late dispatch, and lets the id start a new run', async () => {
    const { ledger, id, ref, admit } = await world();
    await admit('run-again-0001');
    await ledger.discard(id, 'run-again-0001');
    expect(await ledger.claim(ref('run-again-0001'), 'w', 45_000)).toBeUndefined();
    expect((await admit('run-again-0001')).created).toBe(true);
  });

  it('fences a verified run before deletion, even when its old submission arrives again', async () => {
    const { ledger, id, admit, get } = await world();
    const runId = 'run-retired-0001';
    await admit(runId);
    const input = { projectId: id, runId, identity: 'original-body', requestDigest: runId };
    expect(await ledger.retire(input)).toEqual({ present: true });
    expect(await ledger.retire(input)).toEqual({ present: true });
    await ledger.discard(id, runId);
    expect(await get(runId)).toBeUndefined();
    expect(await ledger.retire(input)).toEqual({ present: false });
    await expect(admit(runId)).rejects.toMatchObject({ code: 'run_conflict' });
    await expect(ledger.retire({ ...input, identity: 'another-body' })).rejects.toMatchObject({
      code: 'run_conflict',
    });
  });

  it('fences an absent id without starting a run, and leaves a foreign run unfenced', async () => {
    const { ledger, id, admit, get } = await world();
    const absent = { projectId: id, runId: 'run-absent-001', identity: 'rejected-body' };
    expect(await ledger.retire(absent)).toEqual({ present: false });
    expect(await ledger.retire(absent)).toEqual({ present: false });
    await expect(admit(absent.runId)).rejects.toMatchObject({ code: 'run_conflict' });
    const foreign = 'run-foreign-001';
    await admit(foreign, ANN);
    await expect(
      ledger.retire({ projectId: id, runId: foreign, identity: 'wrong-body', requestDigest: 'x' }),
    ).rejects.toMatchObject({ code: 'run_conflict' });
    expect(await get(foreign)).toBeDefined();
    expect((await admit(foreign)).created).toBe(false);
  });

  it('blocks a submission that was normalizing before the absent id was fenced', async () => {
    const storage = make();
    const project = await new Directory(storage).createProject('late-submission');
    const ledger = new Ledger(storage);
    let signalStarted!: () => void;
    let releaseSubmission!: () => void;
    const started = new Promise<void>((resolve) => (signalStarted = resolve));
    const release = new Promise<void>((resolve) => (releaseSubmission = resolve));
    let first = true;
    const service = new RunService({
      intake: ledger,
      capabilities: new CapabilityRegistry([
        {
          capability: {
            ...textEcho,
            async normalize(raw, context) {
              if (first) {
                first = false;
                signalStarted();
                await release;
              }
              return textEcho.normalize(raw, context);
            },
          },
          isAvailable: () => true,
        },
      ]),
      dispatcher: { dispatch: async () => undefined },
    });
    const body = { capability: TEXT_ECHO, request: { text: 'hello' } };
    const runId = 'run-late-0001';
    const submission = service.submit(project, runId, body);
    await started;
    expect(await service.retire(project, runId, { submission: body })).toEqual({ present: false });
    releaseSubmission();
    await expect(submission).rejects.toMatchObject({ code: 'run_conflict' });
    expect(await ledger.get(project.id, runId)).toBeUndefined();
  });

  it('fences a legacy run only when its capability and end user match', async () => {
    const { ledger, id, admit, get } = await world();
    const runId = 'run-legacy-0001';
    await admit(runId, ANN);
    const input = {
      projectId: id,
      runId,
      identity: 'legacy-ann',
      legacy: { capability: 'c@1', endUserId: ANN },
    };
    await expect(
      ledger.retire({
        ...input,
        identity: 'legacy-ben',
        legacy: { ...input.legacy, endUserId: BEN },
      }),
    ).rejects.toMatchObject({ code: 'run_conflict' });
    expect(await ledger.retire(input)).toEqual({ present: true });
    await ledger.discard(id, runId);
    expect(await get(runId)).toBeUndefined();
    await expect(admit(runId, ANN)).rejects.toMatchObject({ code: 'run_conflict' });
    const absent = { ...input, runId: 'run-legacy-absent' };
    expect(await ledger.retire(absent)).toEqual({ present: false });
    await expect(admit(absent.runId, ANN)).rejects.toMatchObject({ code: 'run_conflict' });
  });

  it('repeats a raw-body fence after capability availability changes', async () => {
    const storage = make();
    const project = await new Directory(storage).createProject('retire');
    const ledger = new Ledger(storage);
    let available = true;
    const service = new RunService({
      intake: ledger,
      capabilities: new CapabilityRegistry([
        { capability: textEcho, isAvailable: () => available },
      ]),
      dispatcher: { dispatch: async () => undefined },
    });
    const body = { submission: { capability: TEXT_ECHO, request: { text: 'hello' } } };
    expect(await service.retire(project, 'run-changing-01', body)).toEqual({ present: false });
    available = false;
    expect(await service.retire(project, 'run-changing-01', body)).toEqual({ present: false });
    available = true;
    await service.submit(project, 'run-changing-03', body.submission);
    available = false;
    expect(await service.retire(project, 'run-changing-03', body)).toEqual({ present: true });
    expect(await service.retire(project, 'run-changing-03', body)).toEqual({ present: true });
    await expect(
      ledger.admit({
        projectId: project.id,
        runId: 'run-changing-02',
        capability: TEXT_ECHO,
        request: { text: 'hello' },
        requestDigest: 'known',
      }),
    ).resolves.toBeDefined();
    await expect(service.retire(project, 'run-changing-02', body)).rejects.toMatchObject({
      code: 'run_conflict',
    });
    available = true;
    // The direct admission's digest is deliberately different, so availability alone cannot claim it.
    await expect(service.retire(project, 'run-changing-02', body)).rejects.toMatchObject({
      code: 'run_conflict',
    });
  });

  it('uses the admitted raw body to prove ownership after normalized defaults change', async () => {
    const storage = make();
    const project = await new Directory(storage).createProject('changing-defaults');
    const ledger = new Ledger(storage);
    let defaultModel = 'first';
    const service = new RunService({
      intake: ledger,
      capabilities: new CapabilityRegistry([
        {
          capability: {
            ...textEcho,
            async normalize(raw, context) {
              return { ...(await textEcho.normalize(raw, context)), model: defaultModel };
            },
          },
          isAvailable: () => true,
        },
      ]),
      dispatcher: { dispatch: async () => undefined },
    });
    const body = { capability: TEXT_ECHO, request: { text: 'hello' } };
    const runId = 'run-default-001';
    await service.submit(project, runId, body);
    defaultModel = 'second';
    await expect(
      service.retire(project, runId, {
        submission: { ...body, request: { text: 'hello', ignored: true } },
      }),
    ).rejects.toMatchObject({ code: 'run_conflict' });
    expect(await service.retire(project, runId, { submission: body })).toEqual({ present: true });
  });

  it.each(['project_restricted', 'deployment_disabled'])(
    'fences a %s submission without treating a directory refusal as a capability decision',
    async (reason) => {
      const { directory, ledger, id, get } = await world();
      const project = await directory.getProject(id);
      const denied = new DomainError('forbidden', 'Tool restricted', { reason });
      let restriction: 'directory' | 'capability' | undefined;
      const service = new RunService({
        intake: ledger,
        connections: async () => {
          if (restriction === 'directory') throw denied;
          return [];
        },
        capabilities: new CapabilityRegistry([
          {
            capability: {
              ...textEcho,
              normalize(raw, context) {
                if (restriction === 'capability') throw denied;
                return textEcho.normalize(raw, context);
              },
            },
            isAvailable: () => true,
          },
        ]),
        dispatcher: { dispatch: async () => undefined },
      });
      const submission = { capability: TEXT_ECHO, request: { text: 'hello' } };
      const foreign = { ...submission, request: { text: 'other' } };
      const original = await service.submit(project, 'run-foreign', foreign);
      restriction = 'directory';
      await expect(service.retire(project, 'run-lookup', { submission })).rejects.toBe(denied);
      restriction = 'capability';
      await expect(service.submit(project, 'run-denied', submission)).rejects.toBe(denied);
      await expect(service.retire(project, 'run-foreign', { submission })).rejects.toMatchObject({
        code: 'run_conflict',
      });
      expect(await get('run-foreign')).toEqual(original.run);
      expect(await service.retire(project, 'run-denied', { submission })).toEqual({
        present: false,
      });
      restriction = undefined;
      await expect(service.submit(project, 'run-denied', submission)).rejects.toMatchObject({
        code: 'run_conflict',
      });
      expect((await service.submit(project, 'run-lookup', submission)).created).toBe(true);
    },
  );

  it('does not turn an unexpected normalization failure into an absent fence', async () => {
    const storage = make();
    const project = await new Directory(storage).createProject('normalizer-failure');
    const ledger = new Ledger(storage);
    let failing = false;
    const service = new RunService({
      intake: ledger,
      capabilities: new CapabilityRegistry([
        {
          capability: {
            ...textEcho,
            normalize: (raw, context) => {
              if (failing) throw new Error('temporary dependency failure');
              return textEcho.normalize(raw, context);
            },
          },
          isAvailable: () => true,
        },
      ]),
      dispatcher: { dispatch: async () => undefined },
    });
    const body = { capability: TEXT_ECHO, request: { text: 'hello' } };
    await service.submit(project, 'run-owned-0001', body);
    failing = true;
    expect(await service.retire(project, 'run-owned-0001', { submission: body })).toEqual({
      present: true,
    });
    await expect(
      service.retire(project, 'run-unfenced-01', {
        submission: body,
      }),
    ).rejects.toThrow('temporary dependency failure');
    expect(
      await ledger.admit({
        projectId: project.id,
        runId: 'run-unfenced-01',
        capability: TEXT_ECHO,
        request: { text: 'hello' },
        requestDigest: 'known',
      }),
    ).toMatchObject({ created: true });
  });

  it('caps permanent fences per project without breaking repeats at the cap', async () => {
    const storage = make();
    const project = await new Directory(storage).createProject('fence-cap');
    const ledger = new Ledger(storage, { maxRetiredIdsPerProject: 2 });
    const first = { projectId: project.id, runId: 'run-capped-0001', identity: 'body-1' };
    const second = { projectId: project.id, runId: 'run-capped-0002', identity: 'body-2' };
    expect(await ledger.retire(first)).toEqual({ present: false });
    expect(await ledger.retire(second)).toEqual({ present: false });
    expect(await ledger.retire(first)).toEqual({ present: false });
    await expect(
      ledger.retire({ projectId: project.id, runId: 'run-capped-0003', identity: 'body-3' }),
    ).rejects.toMatchObject({
      code: 'quota_exceeded',
      detail: { reason: 'project-retired-ids' },
    });
    expect(await storage.transaction((tx) => tx.countRetiredRuns(project.id))).toBe(2);
    expect(
      await ledger.admit({
        projectId: project.id,
        runId: 'run-capped-0003',
        capability: TEXT_ECHO,
        request: { text: 'hello' },
        requestDigest: 'admitted',
      }),
    ).toMatchObject({ created: true });
  });

  it('caps permanent fences across projects while allowing repeat retirements', async () => {
    const storage = make();
    const directory = new Directory(storage);
    const firstProject = await directory.createProject('fence-first');
    const secondProject = await directory.createProject('fence-second');
    const ledger = new Ledger(storage, { maxRetiredIdsPerProject: 3, maxRetiredIdsTotal: 2 });
    const first = { projectId: firstProject.id, runId: 'run-global-0001', identity: 'body-1' };
    const second = { projectId: secondProject.id, runId: 'run-global-0002', identity: 'body-2' };
    expect(await ledger.retire(first)).toEqual({ present: false });
    expect(await ledger.retire(second)).toEqual({ present: false });
    expect(await ledger.retire(first)).toEqual({ present: false });
    await expect(
      ledger.retire({ projectId: secondProject.id, runId: 'run-global-0003', identity: 'body-3' }),
    ).rejects.toMatchObject({
      code: 'quota_exceeded',
      detail: { reason: 'service-retired-ids' },
    });
    expect(await storage.transaction((tx) => tx.countRetiredRuns())).toBe(2);
  });

  it('removes retired id metadata when its project is deleted', async () => {
    const storage = make();
    const directory = new Directory(storage);
    const project = await directory.createProject('short-lived');
    const ledger = new Ledger(storage);
    await ledger.retire({
      projectId: project.id,
      runId: 'run-retired-away',
      identity: 'original-body',
    });
    await directory.removeProject(project.id);
    expect(
      await storage.transaction((tx) => tx.getRetiredRun(project.id, 'run-retired-away')),
    ).toBeUndefined();
  });

  it('ends the wait of whoever watches', async () => {
    holdTimers();
    const { ledger, id, ref, admit, working } = await world();
    await admit('run-watch-0001');
    const queued = ledger.watch(id, 'run-watch-0001', 20_000);
    await ledger.discard(id, 'run-watch-0001');
    expect(await queued).toBeUndefined();
    await working('run-watch-0002');
    await ledger.discard(id, 'run-watch-0002');
    const stopping = ledger.watch(id, 'run-watch-0002', 20_000);
    await ledger.settle(ref('run-watch-0002'), 'w', { status: 'succeeded' });
    expect(await stopping).toBeUndefined();
  });

  it("takes all of one person's runs away, and no one else's", async () => {
    const { ledger, id, admit, working, settled, get } = await world();
    await settled('run-ann-done1', { status: 'succeeded', state: {} }, ANN);
    await settled('run-ann-asks1', ASKS, ANN);
    await admit('run-ann-next1', ANN);
    await working('run-ann-work1', ANN);
    await admit('run-ben-next1', BEN);
    await admit('run-noone-001');
    expect(await ledger.discardOfEndUser(id, ANN)).toEqual({
      deleted: 3,
      stopping: 1,
      more: false,
    });
    expect(await ledger.discardOfEndUser(id, ANN)).toEqual(STOPPING);
    await ledger.settle({ projectId: id, runId: 'run-ann-work1' }, 'w', { status: 'succeeded' });
    expect(await ledger.discardOfEndUser(id, ANN)).toEqual(NOTHING);
    expect((await ledger.list(id, { limit: 10 })).runs.map((run) => run.id).sort()).toEqual([
      'run-ben-next1',
      'run-noone-001',
    ]);
    expect(await get('run-ben-next1')).toMatchObject({ status: 'queued' });
  });

  it('takes a lot of them away in several calls, so none holds the store long', async () => {
    const { ledger, id, admit } = await world();
    for (let i = 0; i < 450; i += 1) {
      const runId = `run-many-${String(i).padStart(4, '0')}`;
      await admit(runId, ANN);
      await ledger.cancel(id, runId);
    }
    expect([
      await ledger.discardOfEndUser(id, ANN),
      await ledger.discardOfEndUser(id, ANN),
      await ledger.discardOfEndUser(id, ANN),
      await ledger.discardOfEndUser(id, ANN),
    ]).toEqual([
      { deleted: 200, stopping: 0, more: true },
      { deleted: 200, stopping: 0, more: true },
      { deleted: 50, stopping: 0, more: false },
      NOTHING,
    ]);
  });

  it('serves the key of the project only, and tells another nothing', async () => {
    const h = await startHarness({
      storage: make(),
      capabilities: [textEchoBinding(), confirmedAddBinding()],
    });
    try {
      const [mine, other] = await Promise.all(
        ['mine', 'other'].map(async (name) => {
          const { id } = await h.client.createProject(name);
          return h.client.withToken((await h.client.issueKey(id, 'k')).secret);
        }),
      );
      const body = { capability: TEXT_ECHO, request: { text: 'x' }, endUserId: ANN };
      await mine!.runToCompletion('run-mine-00001', body);
      expect(await other!.deleteRun('run-mine-00001')).toEqual(NOTHING);
      expect(await other!.deleteEndUserRuns(ANN)).toEqual(NOTHING);
      expect((await mine!.getRun('run-mine-00001')).status).toBe('succeeded');
      expect(await mine!.deleteRun('run-mine-00001')).toEqual(GONE);
      expect(await mine!.deleteRun('run-mine-00001')).toEqual(NOTHING);
      const ask = { capability: CONFIRMED_ADD, request: { add: 1 }, endUserId: ANN };
      const asked = await mine!.runToCompletion('run-mine-00002', ask);
      expect(await mine!.deleteEndUserRuns(ANN)).toEqual(GONE);
      const answer = { actionId: asked.action?.id ?? '', answer: { ok: true } };
      // Each call is made when it is awaited: one made earlier can be refused before anything waits
      // for it, which the process reports as a rejection nobody handled.
      for (const call of [
        () => mine!.getRun('run-mine-00002', 5),
        () => mine!.answerRun('run-mine-00002', answer),
      ])
        await expect(call()).rejects.toMatchObject({ code: 'not_found', status: 404 });
      await expect(mine!.deleteEndUserRuns('ann@example.com')).rejects.toThrow(/^endUserId: /);
      await expect(h.client.deleteRun('run-mine-00001')).rejects.toBeInstanceOf(PlatformApiError);
    } finally {
      await h.close();
    }
  });

  it('retiring through the public client fences late writes without changing ordinary deletion', async () => {
    const h = await startHarness({ storage: make(), capabilities: [textEchoBinding()] });
    try {
      const { id } = await h.client.createProject('fenced');
      const client = h.client.withToken((await h.client.issueKey(id, 'key')).secret);
      const body = { capability: TEXT_ECHO, request: { text: 'hello' }, endUserId: ANN };
      const runId = 'run-fenced-0001';
      await client.runToCompletion(runId, body);
      expect(await client.retireRun(runId, body)).toEqual({ present: true });
      expect(await client.deleteRun(runId)).toEqual(GONE);
      expect(await client.retireRun(runId, body)).toEqual({ present: false });
      await expect(client.putRun(runId, body)).rejects.toMatchObject({ code: 'run_conflict' });

      const invalid = { ...body, request: { text: 42 } };
      await expect(client.putRun('run-invalid-001', invalid)).rejects.toMatchObject({
        code: 'invalid_request',
      });
      expect(await client.retireRun('run-invalid-001', invalid)).toEqual({ present: false });
      await expect(client.putRun('run-invalid-001', body)).rejects.toMatchObject({
        code: 'run_conflict',
      });

      const foreign = 'run-foreign-002';
      await client.runToCompletion(foreign, body);
      await expect(
        client.retireRun(foreign, { ...body, request: { text: 'different' } }),
      ).rejects.toMatchObject({ code: 'run_conflict' });
      expect((await client.getRun(foreign)).status).toBe('succeeded');
      expect(
        await client.retireRun(foreign, { legacy: { capability: TEXT_ECHO, endUserId: ANN } }),
      ).toEqual({ present: true });
    } finally {
      await h.close();
    }
  });

  it('needs no other traffic than repeated deletes to get rid of a run whose executor vanished', async () => {
    let now = new Date('2026-12-06T10:00:00.000Z');
    const sweeps: Promise<unknown>[] = [];
    const h = await startHarness({
      storage: make(),
      clock: () => now,
      defer: (work) => void sweeps.push(work),
    });
    try {
      const { id: projectId } = await h.client.createProject('p');
      const caller = h.client.withToken((await h.client.issueKey(projectId, 'k')).secret);
      const ref = { projectId, runId: 'run-vanished-1' };
      await h.host.ledger.admit({
        ...ref,
        capability: TEXT_ECHO,
        request: { text: 'x' },
        requestDigest: 'd',
        endUserId: ANN,
      });
      await h.host.ledger.claim(ref, 'gone', 45_000);
      expect(await caller.deleteEndUserRuns(ANN)).toEqual(STOPPING);
      now = new Date('2026-12-06T10:05:00.000Z');
      await caller.deleteEndUserRuns(ANN);
      await Promise.all(sweeps);
      expect(await caller.deleteEndUserRuns(ANN)).toEqual(NOTHING);
    } finally {
      await h.close();
    }
  });
});

it('finds the runs of an end user by an index, not by reading every run of the project', async () => {
  const db = new DatabaseSync(':memory:');
  const asked: [string, TSqlValue[]][] = [];
  const storage = new SqliteStorage({
    all: (sql, ...params) => {
      asked.push([sql, params]);
      return db.prepare(sql).all(...params) as Record<string, TSqlValue>[];
    },
    run: (sql, ...params) => void db.prepare(sql).run(...params),
    transaction: (fn) => fn(),
  });
  await storage.transaction((tx) => tx.endUserRuns('p', ANN, 10));
  const [sql, params] = asked.at(-1)!;
  expect(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params)).toMatchObject([
    { detail: expect.stringMatching(/USING INDEX runs_end_user \(project_id=\? AND <expr>=\?\)/) },
  ]);
});

it('upgrades an existing SQLite store and keeps a retired id across reopen', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema_version', '1')",
  );
  const sql = {
    all: (statement: string, ...params: TSqlValue[]) =>
      db.prepare(statement).all(...params) as Record<string, TSqlValue>[],
    run: (statement: string, ...params: TSqlValue[]) => void db.prepare(statement).run(...params),
    transaction: <T>(work: () => Promise<T>) => work(),
  };
  const opened = new SqliteStorage(sql);
  expect(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value).toBe('5');
  await opened.transaction((tx) => tx.putRetiredRun('project', 'run-00000001', 'original-body'));
  const reopened = new SqliteStorage(sql);
  expect(await reopened.transaction((tx) => tx.getRetiredRun('project', 'run-00000001'))).toBe(
    'original-body',
  );
  db.exec("UPDATE meta SET value = '999' WHERE key = 'schema_version'");
  expect(() => new SqliteStorage(sql)).toThrow(/newer version/);
  db.close();
});
