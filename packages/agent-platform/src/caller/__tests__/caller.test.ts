import { expect, it } from 'vitest';

import { PlatformApiError } from '../../client/client.js';
import type { IRunView } from '../../contracts/index.js';
import { startHarness } from '../../__tests__/helpers.js';
import { CONFIRMED_ADD, confirmedAddBinding } from '../../__tests__/toy.js';
import { createCaller, type ICall } from '../caller.js';
import { isFinal } from '../outside.js';
import { createLeftovers, type ILeftover, type TLeftoverStep } from '../leftovers.js';

it('stops retrying an explicit project or deployment denial and preserves other retry policies', () => {
  for (const reason of ['project_restricted', 'deployment_disabled']) {
    expect(isFinal(new PlatformApiError('forbidden', 403, 'Unavailable option', { reason }))).toBe(
      true,
    );
    expect(isFinal(new PlatformApiError('internal', 500, 'Recovery pending', { reason }))).toBe(
      false,
    );
  }
  expect(isFinal(new PlatformApiError('forbidden', 403, 'Check credentials'))).toBe(false);
  expect(isFinal(new PlatformApiError('project_suspended', 403, 'Suspended'))).toBe(false);
});

it('recovers a kept request and action after lost receipts against the run service', async () => {
  const service = await startHarness({ capabilities: [confirmedAddBinding()] });
  try {
    const project = await service.client.createProject('durable caller');
    const client = service.client.withToken(
      (await service.client.issueKey(project.id, 'caller')).secret,
    );
    const body = JSON.stringify({ capability: CONFIRMED_ADD, request: { add: 4 } });
    let time = Date.now();
    let call: ICall | undefined = {
      id: 'one',
      state: 'new',
      run: 'durable-run-one',
      body: '',
      tries: 0,
      tryAt: time,
      giveUpAt: time + 120_000,
    };
    const kept = new Map<string, { ok: boolean }>();
    const drops = new Map<string, ILeftover<number> & { tryAt: number }>();
    let effects = 0;
    let ends = 0;
    let counted = 0;
    let lostPut = false;
    let lostAnswer = false;
    const submitted: string[] = [];
    const ground = {
      now: () => time,
      change: <T>(work: () => T): T => work(),
      beside: (_what: string, work: () => Promise<void>) => {
        void work();
      },
      log: () => undefined,
    };
    const leftovers = createLeftovers<number, IRunView>({
      ground,
      closed: () => false,
      lookAgainMs: 1_000,
      client: {
        cancelRun: (id) => client.cancelRun(id),
        deleteRun: (id) => client.deleteRun(id),
      },
      rows: {
        get: (id) => drops.get(id),
        still: (read) => {
          const row = drops.get(read.run);
          return (
            row?.step === read.step &&
            row.tries === read.tries &&
            row.tryAt === read.tryAt &&
            row.use === read.use
          );
        },
        put(id, step, use, tries, tryAt) {
          drops.set(id, { run: id, step, use, tries, tryAt });
        },
        remove(id, step: TLeftoverStep) {
          if (drops.get(id)?.step === step) drops.delete(id);
        },
        due: (now) => [...drops.values()].filter((one) => one.tryAt <= now).map((one) => one.run),
        nextAt: () => Math.min(...[...drops.values()].map((one) => one.tryAt)),
      },
      host: {
        useOf: (run) => run.usage?.units,
        count: (use) => {
          counted += use ?? 0;
        },
        settle: async () => undefined,
      },
    });

    const caller = () =>
      createCaller<ICall, { ok: boolean }, { ok: boolean }, IRunView>({
        ground,
        what: 'caller',
        closed: () => false,
        lookAgainMs: 1_000,
        client: {
          async putRun(id, request) {
            submitted.push(JSON.stringify(request));
            const run = await client.putRun(id, request);
            if (!lostPut) {
              lostPut = true;
              throw new PlatformApiError('network', 0, 'The submission receipt was lost');
            }
            return run;
          },
          getRun: (id, wait) => client.getRun(id, wait),
          retireRun: (id, request) => client.retireRun(id, request),
          async answerRun(id, answer) {
            const run = await client.answerRun(id, answer);
            if (!lostAnswer) {
              lostAnswer = true;
              throw new PlatformApiError('network', 0, 'The answer receipt was lost');
            }
            return run;
          },
        },
        rows: {
          open: () => call,
          still: (read) => call?.state === read.state && call.run === read.run,
          set: (_read, change) => {
            if (call) call = { ...call, ...change };
          },
          kept: (run, action) => kept.get(`${run}:${action}`),
          keep: (run, action, effect) => {
            kept.set(`${run}:${action}`, effect);
          },
          nextAt: () => call?.tryAt,
        },
        host: {
          prepare(read) {
            call = { ...read, state: 'ready', body };
            return Promise.resolve(true);
          },
          isCurrent: () => true,
          refresh: () => undefined,
          carryOut: () => {
            effects += 1;
            return { ok: true };
          },
          answerOf: (answer) => answer,
          moved: () => true,
          over(read) {
            ends += 1;
            call = undefined;
            leftovers.finished(read.run, 2);
            return true;
          },
          taken: () => {
            call = undefined;
          },
          held(read) {
            call = { ...read, tryAt: time + 1_000, tries: read.tries + 1 };
            return false;
          },
          giveUp: () => {
            call = undefined;
          },
          stop: () => {
            call = undefined;
          },
          abandoned: (run) => leftovers.abandoned(run),
        },
      });

    const first = caller();
    first.go();
    await first.idle();
    expect(call?.state).toBe('ready');
    time += 1_000;
    const second = caller();
    second.wake(time);
    await second.idle();
    expect(call?.state).toBe('sent');
    expect(effects).toBe(1);
    time += 1_000;
    const third = caller();
    third.wake(time);
    await third.idle();
    await leftovers.idle();

    expect(submitted).toEqual([body, body]);
    expect(effects).toBe(1);
    expect(ends).toBe(1);
    expect(counted).toBe(2);
    expect(call).toBeUndefined();
    expect(drops.size).toBe(0);
    await expect(client.getRun('durable-run-one')).rejects.toMatchObject({ code: 'not_found' });
  } finally {
    await service.close();
  }
});

it('fences a stale request before trusting or replacing its run', async () => {
  const body = JSON.stringify({ capability: CONFIRMED_ADD, request: { add: 4 } });
  const run: IRunView = {
    id: 'old-run',
    projectId: 'project',
    capability: CONFIRMED_ADD,
    status: 'succeeded',
    createdAt: new Date(0).toISOString(),
  };
  for (const outcome of ['absent', 'present', 'gone', 'foreign'] as const) {
    let call: ICall | undefined = {
      id: 'call',
      state: 'ready',
      run: run.id,
      body,
      tries: 1,
      tryAt: 1_000,
      giveUpAt: 10_000,
    };
    const events: string[] = [];
    const caller = createCaller<ICall, string, string, IRunView>({
      ground: {
        now: () => 1_000,
        change: (work) => work(),
        beside: (_what, work) => {
          void work();
        },
        log: () => undefined,
      },
      what: 'stale caller',
      closed: () => false,
      lookAgainMs: 1_000,
      client: {
        putRun: async () => {
          throw new Error('A stale body was sent again');
        },
        getRun: async () => {
          events.push('get');
          if (outcome === 'gone') throw new PlatformApiError('not_found', 404, 'Gone');
          return run;
        },
        answerRun: async () => {
          throw new Error('The finished run asked for an answer');
        },
        retireRun: async (id, request) => {
          expect(id).toBe(run.id);
          expect(JSON.stringify(request)).toBe(body);
          events.push('retire');
          if (outcome === 'foreign')
            throw new PlatformApiError('run_conflict', 409, 'Another request owns this id');
          return { present: outcome !== 'absent' };
        },
      },
      rows: {
        open: () => call,
        still: (read) => call?.state === read.state && call.run === read.run,
        set: (_read, change) => {
          if (call) call = { ...call, ...change };
        },
        kept: () => undefined,
        keep: () => undefined,
        nextAt: () => call?.tryAt,
      },
      host: {
        prepare: async () => false,
        isCurrent: () => false,
        refresh: () => {
          events.push('refresh');
          call = undefined;
        },
        carryOut: () => '',
        answerOf: (answer) => answer,
        moved: () => false,
        over: () => {
          events.push('over');
          call = undefined;
          return true;
        },
        taken: () => {
          events.push('replace');
          call = undefined;
        },
        held: () => false,
        giveUp: () => undefined,
        stop: () => undefined,
        abandoned: () => undefined,
      },
    });
    caller.go();
    await caller.idle();
    expect(events).toEqual(
      outcome === 'absent'
        ? ['retire', 'refresh']
        : outcome === 'gone'
          ? ['retire', 'get', 'refresh']
          : outcome === 'foreign'
            ? ['retire', 'replace']
            : ['retire', 'get', 'over'],
    );
  }
});

it('keeps a newer cleanup row when an older cancellation fails', async () => {
  type TUse = { units: number; searches: number };
  const drops = new Map<string, ILeftover<TUse>>();
  const settled: (TUse | undefined)[] = [];
  let attempts = 0;
  let reached!: () => void;
  let failFirst!: (error: Error) => void;
  let failSecond!: (error: Error) => void;
  const firstEntered = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const first = new Promise<IRunView>((_resolve, reject) => {
    failFirst = reject;
  });
  const second = new Promise<IRunView>((_resolve, reject) => {
    failSecond = reject;
  });
  const ground = {
    now: () => 1_000,
    change: <T>(work: () => T): T => work(),
    beside: (_what: string, work: () => Promise<void>) => {
      void work();
    },
    log: () => undefined,
  };
  const left = createLeftovers<TUse, IRunView>({
    ground,
    closed: () => false,
    lookAgainMs: 1_000,
    client: {
      cancelRun: () => {
        attempts += 1;
        if (attempts === 1) {
          reached();
          return first;
        }
        return second;
      },
      deleteRun: async () => ({ deleted: 1, stopping: 0, more: false }),
    },
    rows: {
      get: (run) => drops.get(run),
      still(read) {
        const row = drops.get(read.run);
        return (
          row?.step === read.step &&
          row.tries === read.tries &&
          row.tryAt === read.tryAt &&
          row.use?.units === read.use?.units &&
          row.use?.searches === read.use?.searches
        );
      },
      put(run, step, use, tries, tryAt) {
        drops.set(run, { run, step, use, tries, tryAt });
      },
      remove(run, step) {
        if (drops.get(run)?.step === step) drops.delete(run);
      },
      due: (now) => [...drops.values()].filter((one) => one.tryAt <= now).map((one) => one.run),
      nextAt: () => drops.get('one')?.tryAt,
    },
    host: {
      useOf: () => undefined,
      count: () => undefined,
      settle: async (_run, use) => {
        settled.push(use);
      },
    },
  });

  left.abandoned('one', { units: 0, searches: 0 });
  await firstEntered;
  // The request may have arrived after this stop began; its use is no longer known to be zero.
  left.abandoned('one');
  left.abandoned('one', { units: 0, searches: 0 });
  expect(drops.get('one')?.use).toBeUndefined();
  failFirst(new PlatformApiError('network', 0, 'No cancellation receipt'));
  await expect.poll(() => attempts).toBe(2);
  expect(drops.get('one')?.use).toBeUndefined();
  failSecond(new PlatformApiError('not_found', 404, 'Gone'));
  await left.idle();
  expect(settled).toEqual([undefined]);
  expect(drops.size).toBe(0);
});

it('does not restart a run after its settlement has begun', async () => {
  const drops = new Map<string, ILeftover<number>>();
  let counted = 0;
  let settlements = 0;
  let cancellations = 0;
  let deletions = 0;
  let reached!: () => void;
  let finish!: () => void;
  const settling = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const finishSettling = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const left = createLeftovers<number, IRunView>({
    ground: {
      now: () => 1_000,
      change: (work) => work(),
      beside: (_what, work) => {
        void work();
      },
      log: () => undefined,
    },
    closed: () => false,
    lookAgainMs: 1_000,
    client: {
      cancelRun: async () => {
        cancellations += 1;
        throw new Error('A settled run was stopped again');
      },
      deleteRun: async () => {
        deletions += 1;
        return { deleted: 1, stopping: 0, more: false };
      },
    },
    rows: {
      get: (run) => drops.get(run),
      still(read) {
        const row = drops.get(read.run);
        return (
          row?.step === read.step &&
          row.use === read.use &&
          row.tries === read.tries &&
          row.tryAt === read.tryAt
        );
      },
      put(run, step, use, tries, tryAt) {
        drops.set(run, { run, step, use, tries, tryAt });
      },
      remove(run, step) {
        if (drops.get(run)?.step === step) drops.delete(run);
      },
      due: (now) => [...drops.values()].filter((one) => one.tryAt <= now).map((one) => one.run),
      nextAt: () => drops.get('one')?.tryAt,
    },
    host: {
      useOf: () => 5,
      count: (use) => {
        counted += use ?? 0;
      },
      settle: async () => {
        settlements += 1;
        reached();
        await finishSettling;
      },
    },
  });

  left.finished('one', 5);
  await settling;
  left.abandoned('one');
  expect(drops.get('one')).toMatchObject({ step: 'settle', use: 5 });
  finish();
  await left.idle();
  expect({ counted, settlements, cancellations, deletions }).toEqual({
    counted: 5,
    settlements: 1,
    cancellations: 0,
    deletions: 1,
  });
  expect(drops.size).toBe(0);
});

it('releases a conflicting id without cancelling or deleting its run', async () => {
  const drops = new Map<string, ILeftover<number>>();
  const events: string[] = [];
  const left = createLeftovers<number, IRunView>({
    ground: {
      now: () => 1_000,
      change: (work) => work(),
      beside: (_what, work) => {
        void work();
      },
      log: () => undefined,
    },
    closed: () => false,
    lookAgainMs: 1_000,
    client: {
      cancelRun: async () => {
        throw new Error('The foreign run was cancelled');
      },
      deleteRun: async () => {
        throw new Error('The foreign run was deleted');
      },
    },
    rows: {
      get: (run) => drops.get(run),
      still(read) {
        const row = drops.get(read.run);
        return (
          row?.step === read.step &&
          row.use === read.use &&
          row.tries === read.tries &&
          row.tryAt === read.tryAt
        );
      },
      put(run, step, use, tries, tryAt) {
        drops.set(run, { run, step, use, tries, tryAt });
      },
      remove(run, step) {
        if (drops.get(run)?.step === step) drops.delete(run);
      },
      due: (now) => [...drops.values()].filter((one) => one.tryAt <= now).map((one) => one.run),
      nextAt: () => drops.get('taken')?.tryAt,
    },
    host: {
      beforeStop: async () => ({ kind: 'foreign', use: -1 }),
      stopRecorded: () => {
        events.push('recorded');
      },
      useOf: () => undefined,
      count: () => undefined,
      settle: async (_run, use) => {
        events.push(`settled:${String(use)}`);
      },
      deleteAfterSettle: (use) => use !== -1,
    },
  });

  left.abandoned('taken', 0);
  await left.idle();
  expect(events).toEqual(['recorded', 'settled:-1']);
  expect(drops.size).toBe(0);
});
