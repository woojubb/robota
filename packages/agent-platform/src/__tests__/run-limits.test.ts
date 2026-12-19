import { describe, expect, it } from 'vitest';

import { createCommandClients } from '../adapters/rpc/client.js';
import { deploymentRunCap, memberDailyCap, memberRunCap } from '../application/admission.js';
import { Accounts } from '../application/accounts.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import { Members } from '../application/members.js';
import type { IAdmissionPolicy, ICapabilityExecutor } from '../application/ports.js';
import { RunWorker } from '../application/run-worker.js';
import { createDataHost, httpDataLink } from '../hosts/split.js';
import type { DomainError } from '../kernel/errors.js';
import { sha256Hex } from '../kernel/ids.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { TEST_KEYRING } from './helpers.js';
import { STORAGES } from './storages.js';

const used = (units: number) => ({ units, detail: {}, status: 'reported' as const });
const PASSWORD = 'correct horse battery';

describe.each(STORAGES)('what a run may use over %s storage', (_name, make) => {
  async function world(admission?: IAdmissionPolicy, start = '2026-12-06T10:00:00.000Z') {
    let now = new Date(start);
    const storage = make();
    const clock = () => now;
    const directory = new Directory(storage, clock);
    const accounts = new Accounts(storage, clock);
    const ledger = new Ledger(storage, {
      clock,
      secretBox: createSecretBox(TEST_KEYRING),
      ...(admission ? { admission } : {}),
    });
    const admit = (projectId: string, runId: string, capability = 'c@1') =>
      ledger.admit({ projectId, runId, capability, request: { runId }, requestDigest: runId });
    const claim = (projectId: string, runId: string) =>
      ledger.claim({ projectId, runId }, 'w', 45_000);
    const finish = async (projectId: string, runId: string, units: number) => {
      await admit(projectId, runId);
      await claim(projectId, runId);
      await ledger.settle({ projectId, runId }, 'w', { status: 'succeeded', usage: used(units) });
    };
    return {
      storage,
      directory,
      accounts,
      ledger,
      admit,
      claim,
      finish,
      at: (iso: string) => (now = new Date(iso)),
    };
  }

  it("gives a segment what is left of its project's day, for its own capability", async () => {
    const { directory, admit, claim, finish } = await world();
    const { id } = await directory.createProject('p', {
      maxConcurrentRuns: 5,
      dailyUnitLimit: 100,
    });
    await finish(id, 'run-left-0001', 30);
    await admit(id, 'run-left-0002');
    expect((await claim(id, 'run-left-0002'))?.allowance).toBe(70);
    await admit(id, 'run-left-0003', 'other@1');
    expect((await claim(id, 'run-left-0003'))?.allowance).toBe(100);
  });

  it('gives a resumed segment what is left then, and never less than nothing', async () => {
    const { directory, ledger, admit, claim, finish } = await world();
    const { id } = await directory.createProject('p', {
      maxConcurrentRuns: 5,
      dailyUnitLimit: 100,
    });
    const ref = { projectId: id, runId: 'run-again-0001' };
    await admit(id, ref.runId);
    await claim(id, ref.runId);
    const waiting = await ledger.settle(ref, 'w', {
      status: 'requires_action',
      action: {},
      state: {},
      usage: used(40),
    });
    await admit(id, 'run-again-0002');
    await ledger.answer(id, ref.runId, waiting?.action?.id ?? '', {});
    expect((await claim(id, ref.runId))?.allowance).toBe(60);
    await finish(id, 'run-again-0003', 90);
    expect((await claim(id, 'run-again-0002'))?.allowance).toBe(0);
  });

  it('gives a segment the least that any limit on it leaves, and an operator project only its own', async () => {
    const { directory, accounts, admit, claim, finish } = await world(
      deploymentRunCap(50, memberDailyCap(100, { perAccount: 60 })),
    );
    const ada = await accounts.create('ada@example.com', PASSWORD);
    const bob = await accounts.create('bob@example.com', PASSWORD);
    const limits = { maxConcurrentRuns: 5, dailyUnitLimit: 50 };
    const one = await directory.createProject('one', limits, ada.id);
    const two = await directory.createProject('two', limits, ada.id);
    const bobs = await directory.createProject('bobs', limits, bob.id);
    const operated = await directory.createProject('operated', limits);
    const left = async (projectId: string, runId: string) => {
      await admit(projectId, runId);
      return (await claim(projectId, runId))?.allowance;
    };
    expect(await left(one.id, 'run-least-0001')).toBe(50);
    await finish(one.id, 'run-least-0002', 45);
    // Its project has 5 left; a second project of the same owner has the owner's 15.
    expect(await left(one.id, 'run-least-0003')).toBe(5);
    expect(await left(two.id, 'run-least-0004')).toBe(15);
    await finish(two.id, 'run-least-0005', 15);
    await finish(bobs.id, 'run-least-0006', 10);
    // Everyone together has 30 left, less than Bob's own 40 and 50.
    expect(await left(bobs.id, 'run-least-0007')).toBe(30);
    expect(await left(operated.id, 'run-least-0008')).toBe(50);
  });

  it('takes the allowance from the day a segment starts and counts its use on the day it ends', async () => {
    const { directory, ledger, admit, claim, finish, at } = await world(
      undefined,
      '2026-12-06T23:50:00.000Z',
    );
    const { id } = await directory.createProject('p', {
      maxConcurrentRuns: 5,
      dailyUnitLimit: 100,
    });
    await finish(id, 'run-night-0001', 80);
    await admit(id, 'run-night-0002');
    expect((await claim(id, 'run-night-0002'))?.allowance).toBe(20);
    at('2026-12-07T00:01:00.000Z');
    await ledger.settle({ projectId: id, runId: 'run-night-0002' }, 'w', {
      status: 'succeeded',
      usage: used(20),
    });
    expect((await ledger.usage(id)).capabilities['c@1']).toEqual({ units: 20, runs: 1 });
    await admit(id, 'run-night-0003');
    expect((await claim(id, 'run-night-0003'))?.allowance).toBe(80);
  });

  it('hands the allowance to the executor with the rest of what a segment starts from', async () => {
    const { directory, ledger, admit } = await world();
    const { id } = await directory.createProject('p', { dailyUnitLimit: 100 });
    await admit(id, 'run-handed-0001');
    let given: number | undefined;
    const executor: ICapabilityExecutor = {
      capability: 'c@1',
      isAvailable: () => true,
      execute: async (_request, _signal, context) => {
        given = context.allowance;
        return { result: 'ok', usage: used(1) };
      },
    };
    await new RunWorker(ledger, [executor], {
      owner: 'w',
      leaseMs: 45_000,
      heartbeatMs: 1_000,
    }).runOnce({ projectId: id, runId: 'run-handed-0001' });
    expect(given).toBe(100);
  });

  it('bounds the runs a member starts in a day, whatever became of them', async () => {
    const { directory, accounts, ledger, admit, claim, at } = await world(
      memberRunCap(100, { perAccount: 3 }),
    );
    const ada = await accounts.create('ada@example.com', PASSWORD);
    const limits = { maxConcurrentRuns: 5 };
    const one = await directory.createProject('one', limits, ada.id);
    const two = await directory.createProject('two', limits, ada.id);
    const operated = await directory.createProject('operated', limits);
    await admit(one.id, 'run-count-0001');
    // Neither cancelling a run before it starts, nor failing for nothing, gives one back.
    await ledger.cancel(one.id, 'run-count-0001');
    await admit(one.id, 'run-count-0002', 'other@1');
    await claim(one.id, 'run-count-0002');
    await ledger.settle({ projectId: one.id, runId: 'run-count-0002' }, 'w', { status: 'failed' });
    await admit(two.id, 'run-count-0003');
    // The same submission again is the same run, so it is not counted again.
    expect((await admit(two.id, 'run-count-0003')).created).toBe(false);
    await expect(admit(two.id, 'run-count-0004')).rejects.toMatchObject({
      code: 'quota_exceeded',
      message:
        'Your account started the 3 runs it may start in a day; it can start more from 00:00 UTC',
    });
    // Deleting the project that started them frees nothing.
    await directory.removeProject(one.id);
    await expect(admit(two.id, 'run-count-0005')).rejects.toThrow('Your account started');
    for (let i = 0; i < 4; i += 1) {
      await admit(operated.id, `run-oper-000${i}`);
      await ledger.cancel(operated.id, `run-oper-000${i}`);
    }
    at('2026-12-07T00:00:00.000Z');
    expect((await admit(two.id, 'run-count-0006')).created).toBe(true);
  });

  it('bounds the runs all members start in a day together', async () => {
    const { directory, accounts, admit } = await world(memberRunCap(3, { perAccount: 2 }));
    const limits = { maxConcurrentRuns: 5 };
    const projects: string[] = [];
    for (const name of ['ada', 'bob']) {
      const { id } = await accounts.create(`${name}@example.com`, PASSWORD);
      projects.push((await directory.createProject(name, limits, id)).id);
    }
    const [adas = '', bobs = ''] = projects;
    const operated = await directory.createProject('operated', limits);
    await admit(adas, 'run-all-0001');
    await admit(adas, 'run-all-0002', 'other@1');
    await admit(bobs, 'run-all-0003');
    await expect(admit(bobs, 'run-all-0004')).rejects.toMatchObject({
      code: 'quota_exceeded',
      message:
        'The free runs shared by everyone are used up for today; they start anew at 00:00 UTC',
    });
    expect((await admit(operated.id, 'run-all-0005')).created).toBe(true);
  });

  it('takes the answer to a run already counted, though its account may start no more', async () => {
    const { directory, accounts, ledger, admit, claim } = await world(
      memberRunCap(1, { perAccount: 1 }),
    );
    const ada = await accounts.create('ada@example.com', PASSWORD);
    const { id } = await directory.createProject('one', { maxConcurrentRuns: 5 }, ada.id);
    const ref = { projectId: id, runId: 'run-last-0001' };
    await admit(id, ref.runId);
    await claim(id, ref.runId);
    const waiting = await ledger.settle(ref, 'w', {
      status: 'requires_action',
      action: {},
      state: {},
      usage: used(1),
    });
    const queued = await ledger.answer(id, ref.runId, waiting?.action?.id ?? '', {});
    expect(queued?.status).toBe('queued');
  });

  describe('names the limit it refused', () => {
    const LIMITS = { maxConcurrentRuns: 1, dailyUnitLimit: 50 };
    const tomorrow = '2026-12-07T00:00:00.000Z';

    /** A project whose one run either still works or has finished, and what the next one is told. */
    async function refused(
      admission: IAdmissionPolicy | undefined,
      limits: object,
      spent?: number,
    ) {
      const ctx = await world(admission);
      const { id: owner } = await ctx.accounts.create('ada@example.com', PASSWORD);
      const { id } = await ctx.directory.createProject('p', { ...LIMITS, ...limits }, owner);
      if (spent === undefined) await ctx.admit(id, 'run-first-0001');
      else await ctx.finish(id, 'run-first-0001', spent);
      const error = await ctx.admit(id, 'run-second-001').catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'quota_exceeded' });
      return (error as DomainError).detail;
    }

    it('without a time for the ones that runs at work hold, since room comes back as they end', async () => {
      expect(await refused(undefined, {})).toEqual({ reason: 'project-runs' });
      expect(await refused(deploymentRunCap(1), { maxConcurrentRuns: 5 })).toEqual({
        reason: 'deployment-runs',
      });
    });

    it('with the next 00:00 UTC for the ones of a day', async () => {
      for (const [reason, admission, limits] of [
        ['project-units', undefined, { dailyUnitLimit: 5 }],
        ['account-units', memberDailyCap(100, { perAccount: 5 }), {}],
        ['shared-units', memberDailyCap(5), {}],
        ['account-runs', memberRunCap(9, { perAccount: 1 }), {}],
        ['shared-runs', memberRunCap(1), {}],
      ] as const)
        expect(await refused(admission, limits, 5)).toEqual({ reason, resetsAt: tomorrow });
    });

    it('to the caller of an answer as well', async () => {
      const { directory, ledger, admit, claim } = await world();
      const { id } = await directory.createProject('p', { dailyUnitLimit: 5 });
      const ref = { projectId: id, runId: 'run-answer-001' };
      await admit(id, ref.runId);
      await claim(id, ref.runId);
      const waiting = await ledger.settle(ref, 'w', {
        status: 'requires_action',
        action: {},
        state: {},
        usage: used(5),
      });
      await expect(
        ledger.answer(id, ref.runId, waiting?.action?.id ?? '', {}),
      ).rejects.toMatchObject({
        code: 'quota_exceeded',
        detail: { reason: 'project-units', resetsAt: tomorrow },
      });
    });
  });

  it('refuses a bound on runs that is not a whole number, and words one of 1 as one', async () => {
    expect(() => memberRunCap(-1)).toThrow();
    expect(() => memberRunCap(5, { perAccount: 0.5 })).toThrow();
    const { directory, accounts, admit } = await world(memberRunCap(9, { perAccount: 1 }));
    const ada = await accounts.create('ada@example.com', PASSWORD);
    const { id } = await directory.createProject('one', { maxConcurrentRuns: 5 }, ada.id);
    await admit(id, 'run-single-0001');
    await expect(admit(id, 'run-single-0002')).rejects.toThrow(
      'Your account started the one run it may start in a day; it can start more from 00:00 UTC',
    );
  });

  describe('of a segment nobody settled', () => {
    const noted = { units: 900, detail: { estimatedUnits: 400 }, status: 'unknown' as const };

    it('counts what its executor noted before it vanished, once', async () => {
      const { directory, ledger, admit, claim, at } = await world();
      const { id } = await directory.createProject('p', { dailyUnitLimit: 1_000 });
      const ref = { projectId: id, runId: 'run-noted-0001' };
      await admit(id, ref.runId);
      await claim(id, ref.runId);
      expect(await ledger.spending(ref, 'intruder', noted)).toBeUndefined();
      await ledger.spending(ref, 'w', { ...noted, units: 100 });
      expect((await ledger.spending(ref, 'w', noted))?.status).toBe('running');
      await expect(ledger.spending(ref, 'w', { ...noted, units: -1 })).rejects.toThrow();
      // Nothing is counted while the segment may still say itself what it used.
      expect((await ledger.usage(id)).capabilities).toEqual({});
      at('2026-12-06T10:05:00.000Z');
      expect((await ledger.recover(10)).interrupted).toBe(1);
      const ended = await ledger.get(id, ref.runId);
      expect(ended).toMatchObject({ status: 'failed', usage: noted });
      expect(JSON.stringify(ended)).not.toContain('spending');
      expect((await ledger.usage(id)).capabilities['c@1']).toEqual({ units: 900, runs: 1 });
    });

    it('goes by what the executor settles once it can say, and keeps no note for the next', async () => {
      const { directory, ledger, admit, claim, at } = await world();
      const { id } = await directory.createProject('p', { dailyUnitLimit: 1_000 });
      const ref = { projectId: id, runId: 'run-noted-0002' };
      await admit(id, ref.runId);
      await claim(id, ref.runId);
      await ledger.spending(ref, 'w', noted);
      const waiting = await ledger.settle(ref, 'w', {
        status: 'requires_action',
        action: {},
        state: {},
        usage: used(30),
      });
      await ledger.answer(id, ref.runId, waiting?.action?.id ?? '', {});
      await claim(id, ref.runId);
      at('2026-12-06T10:05:00.000Z');
      await ledger.recover(10);
      expect((await ledger.usage(id)).capabilities['c@1']).toEqual({ units: 30, runs: 1 });
    });

    it('counts it too when the capability ends without saying, and stops one no longer wanted', async () => {
      const { directory, ledger, admit } = await world();
      const { id } = await directory.createProject('p', { maxConcurrentRuns: 2 });
      const work = (runId: string, execute: ICapabilityExecutor['execute']) =>
        new RunWorker(ledger, [{ capability: 'c@1', isAvailable: () => true, execute }], {
          owner: 'w',
          leaseMs: 45_000,
          heartbeatMs: 10_000,
        }).runOnce({ projectId: id, runId });
      await admit(id, 'run-silent-0001');
      await work('run-silent-0001', async (_request, _signal, context) => {
        await context.spending(noted);
        throw new Error('crashed');
      });
      expect(await ledger.get(id, 'run-silent-0001')).toMatchObject({
        status: 'failed',
        usage: noted,
      });
      await admit(id, 'run-silent-0002');
      let went = false;
      await work('run-silent-0002', async (_request, signal, context) => {
        await ledger.cancel(id, 'run-silent-0002');
        await context.spending(used(5));
        went = !signal.aborted;
        return { result: 'ok', usage: used(0) };
      });
      // Told before it spent, not at the next heartbeat.
      expect(went).toBe(false);
      expect((await ledger.get(id, 'run-silent-0002'))?.status).toBe('cancelled');
    });

    it('reaches the data host of a split deployment', async () => {
      let now = new Date('2026-12-06T10:00:00.000Z');
      const host = createDataHost({
        storage: make(),
        gatewayTokens: ['gateway-token-0123456789'],
        executorTokens: ['executor-token-0123456789'],
        clock: () => now,
      });
      const { id } = await host.directory.createProject('p');
      const ref = { projectId: id, runId: 'run-split-0001' };
      await host.ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
      const { execution } = createCommandClients(
        httpDataLink('http://data.test/', 'executor-token-0123456789', (input, init) =>
          host.fetch(new Request(input, init)),
        ),
      );
      await execution.claim(ref, 'w', 45_000);
      await execution.spending(ref, 'w', noted);
      now = new Date('2026-12-06T10:05:00.000Z');
      await host.ledger.recover(10);
      expect((await host.ledger.usage(id)).capabilities['c@1']?.units).toBe(900);
    });
  });

  describe("of a member's day", () => {
    const CAP = memberRunCap(100, {
      perAccount: 3,
      policy: memberDailyCap(1_000, { perAccount: 50 }),
    });
    /** Signs an address up, starts runs until one is refused, and returns how many started. */
    async function rounds(admission: IAdmissionPolicy, addresses: string[], leave = true) {
      const ctx = await world(admission);
      const started: number[] = [];
      for (const [round, email] of addresses.entries()) {
        const { id: owner } = await ctx.accounts.create(email, PASSWORD);
        const { id } = await ctx.directory.createProject('p', { maxConcurrentRuns: 64 }, owner);
        let count = 0;
        for (; count < 10; count += 1) {
          const runId = `run-round${round}-${String(count).padStart(4, '0')}`;
          try {
            await ctx.admit(id, runId);
          } catch (error) {
            expect(error).toMatchObject({ code: 'quota_exceeded' });
            break;
          }
          await ctx.ledger.cancel(id, runId);
        }
        started.push(count);
        if (leave) await ctx.accounts.remove(owner);
      }
      return { ...ctx, started };
    }

    it('goes on for the same address after its account is deleted, and starts anew the next day', async () => {
      const { started, accounts, directory, admit, at } = await rounds(
        CAP,
        Array<string>(4).fill('ada@example.com'),
      );
      expect(started).toEqual([3, 0, 0, 0]);
      at('2026-12-07T00:00:00.000Z');
      const { id: owner } = await accounts.create('ada@example.com', PASSWORD);
      const { id } = await directory.createProject('p', { maxConcurrentRuns: 5 }, owner);
      expect((await admit(id, 'run-nextday-0001')).created).toBe(true);
    });

    it('keeps the units used as well', async () => {
      const ctx = await world(CAP);
      const join = async () => {
        const { id: owner } = await ctx.accounts.create('ada@example.com', PASSWORD);
        return { owner, ...(await ctx.directory.createProject('p', {}, owner)) };
      };
      const first = await join();
      await ctx.finish(first.id, 'run-units-0001', 45);
      await ctx.accounts.remove(first.owner);
      const again = await join();
      await ctx.admit(again.id, 'run-units-0002');
      expect((await ctx.claim(again.id, 'run-units-0002'))?.allowance).toBe(5);
      const members = new Members(
        ctx.storage,
        { account: { units: 50 } },
        () => new Date('2026-12-06T10:00:00.000Z'),
        createSecretBox(TEST_KEYRING),
      );
      expect((await members.usage(again.id, ['c@1']))?.account.capabilities['c@1']).toEqual({
        units: 45,
        runs: 2,
      });
    });

    it('is one for the addresses that reach one mailbox, and their accounts stay apart', async () => {
      const one = ['me@x.example', 'me+1@x.example', 'ME+two@x.example'];
      expect((await rounds(CAP, one, false)).started).toEqual([3, 0, 0]);
      const google = ['a.b@gmail.com', 'ab+c@gmail.com', 'a.b@googlemail.com'];
      expect((await rounds(CAP, google, false)).started).toEqual([3, 0, 0]);
      // Elsewhere a dot makes another mailbox, and a tag alone is an address like any other.
      const apart = ['a.b@x.example', 'ab@x.example', '+tag@x.example', '+other@x.example'];
      expect((await rounds(CAP, apart, false)).started).toEqual([3, 3, 3, 3]);
      const { accounts } = await rounds(CAP, one, false);
      expect((await accounts.list()).map((account) => account.email).sort()).toEqual([
        'me+1@x.example',
        'me+two@x.example',
        'me@x.example',
      ]);
    });

    it('is kept under nothing that tells the address, until two days after it', async () => {
      const { storage, ledger, at } = await rounds(CAP, ['ada@example.com']);
      const box = createSecretBox(TEST_KEYRING);
      const key = `account:${await box.mark('account-day:ada@example.com')}`;
      const kept = () =>
        storage.transaction(async (tx) => (await tx.listDay(key, '2026-12-06'))['c@1']?.runs);
      expect(await kept()).toBe(3);
      // Not the address, nor a digest anyone could make of it, nor what another keyring would make.
      expect(key).not.toContain('ada');
      expect(key).not.toContain(await sha256Hex('ada@example.com'));
      const other = createSecretBox(`k9:${btoa('z'.repeat(32))}`);
      expect(await other.mark('account-day:ada@example.com')).not.toBe(key.slice(8));
      at('2026-12-08T23:59:00.000Z');
      await ledger.recover(10);
      expect(await kept()).toBe(3);
      at('2026-12-09T00:00:00.000Z');
      await ledger.recover(10);
      expect(await kept()).toBeUndefined();
    });

    it('leaves the day of a project as it is when it drops those of accounts', async () => {
      const { directory, ledger, storage, finish, at } = await world();
      const { id } = await directory.createProject('p');
      await finish(id, 'run-olduse-0001', 5);
      at('2027-01-06T00:00:00.000Z');
      await ledger.recover(10);
      expect(await storage.transaction((tx) => tx.listDay(id, '2026-12-06'))).toEqual({
        'c@1': { units: 5, runs: 1 },
      });
    });
  });

  it('keeps the request of a run only until the run ends, and still knows the same submission', async () => {
    const { directory, ledger, admit, claim, at } = await world();
    const { id } = await directory.createProject('p', { maxConcurrentRuns: 9 });
    const request = async (runId: string) => (await ledger.get(id, runId))?.request;
    const ids = ['run-req-failed', 'run-req-cancel', 'run-req-unused', 'run-req-expired'];
    for (const runId of ids) await admit(id, runId);
    await claim(id, 'run-req-failed');
    expect(await request('run-req-failed')).toEqual({ runId: 'run-req-failed' });
    await ledger.settle({ projectId: id, runId: 'run-req-failed' }, 'w', { status: 'failed' });
    await ledger.cancel(id, 'run-req-cancel');
    const expiring = { projectId: id, runId: 'run-req-expired' };
    await claim(id, expiring.runId);
    await ledger.settle(expiring, 'w', { status: 'requires_action', action: {}, state: {} });
    expect(await request(expiring.runId)).toEqual({ runId: expiring.runId });
    at('2026-12-06T12:00:00.000Z');
    expect(await ledger.recover(10)).toMatchObject({ abandoned: 1, expired: 1 });
    for (const runId of ids) expect(await request(runId), runId).toBeUndefined();
    expect((await admit(id, 'run-req-failed')).created).toBe(false);
  });
});
