import { expect, it } from 'vitest';

import { PlatformApiError } from '../../client/client.js';
import type { IRunView } from '../../contracts/index.js';
import { startHarness } from '../../__tests__/helpers.js';
import { CONFIRMED_ADD, confirmedAddBinding } from '../../__tests__/toy.js';
import { createCaller, type ICall } from '../caller.js';
import { createLeftovers, type ILeftover, type TLeftoverStep } from '../leftovers.js';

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
