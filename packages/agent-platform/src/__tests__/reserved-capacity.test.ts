import { describe, expect, it } from 'vitest';

import { deploymentRunCap, memberDailyCap, memberRunCap } from '../application/admission.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import { Members } from '../application/members.js';
import { withReservedCapacity } from '../application/reserved-capacity.js';
import { STORAGES } from './storages.js';

const limits = {
  account: { runs: 3, units: 150, concurrent: 3 },
  project: { runs: 2, units: 100, concurrent: 2 },
};
const usage = (units: number) => ({ units, detail: {}, status: 'reported' as const });

describe.each(STORAGES)('reserved execution capacity on %s', (_name, make) => {
  async function world() {
    const storage = make();
    let now = new Date('2026-12-29T23:55:00Z');
    const clock = () => now;
    const directory = new Directory(storage, clock);
    const create = async (owner: string) => (await directory.createProject('p', {}, owner)).id;
    const first = await create('reserved');
    const second = await create('reserved');
    const third = await create('reserved');
    const free = await create('free');
    const other = await create('other');
    let revoked = false;
    const select = (owner: string) => (owner !== 'free' && !revoked ? limits : undefined);
    const members = new Members(
      storage,
      {
        reserved: select,
        shared: { runs: 1, units: 10 },
        account: { runs: 1, units: 10 },
      },
      clock,
    );
    const ledger = new Ledger(storage, {
      clock,
      admission: withReservedCapacity(
        memberRunCap(1, { policy: memberDailyCap(10, { policy: deploymentRunCap(1) }) }),
        { maxActiveRuns: 4, select },
      ),
    });
    const admit = (projectId: string, runId: string, capability = 'agent.run@1') =>
      ledger.admit({
        projectId,
        runId,
        capability,
        request: { reserved: true },
        requestDigest: runId,
      });
    const finish = async (projectId: string, runId: string, units: number) => {
      await admit(projectId, runId);
      const ref = { projectId, runId };
      await ledger.claim(ref, 'executor', 45_000);
      await ledger.settle(ref, 'executor', { status: 'succeeded', usage: usage(units) });
    };
    return {
      first,
      second,
      third,
      free,
      other,
      ledger,
      members,
      admit,
      finish,
      advance: (seconds: number) => {
        now = new Date(+now + seconds * 1000);
      },
      revoke: () => {
        revoked = true;
      },
    };
  }

  it('isolates both lanes, enforces per-account and deployment bounds and recovers the assigned route', async () => {
    const { first, second, third, free, other, admit, ledger, advance } = await world();
    const trial = await Promise.allSettled([
      admit(first, 'one'),
      admit(first, 'two'),
      admit(first, 'three'),
    ]);
    expect(trial.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    await admit(second, 'four');
    await expect(admit(third, 'five')).rejects.toMatchObject({
      detail: { reason: 'account-active-runs' },
    });
    await admit(other, 'six');
    await expect(admit(other, 'seven')).rejects.toMatchObject({
      detail: { reason: 'deployment-runs' },
    });
    expect((await admit(free, 'free')).run.reserved).toBeUndefined();
    advance(61);
    const { redispatch } = await ledger.recover(20);
    expect(redispatch.filter((ref) => ref.reserved)).toHaveLength(4);
    expect(redispatch.find((ref) => ref.runId === 'free')).toEqual({
      projectId: free,
      runId: 'free',
    });
  });

  it('counts starts across capabilities, including cancelled ones, excluding replay and resumed work', async () => {
    const { first, second, third, free, members, ledger, admit, advance } = await world();
    const ref = { projectId: first, runId: 'one' };
    await admit(first, ref.runId);
    await ledger.cancel(first, ref.runId);
    expect((await admit(first, ref.runId)).created).toBe(false);
    const waiting = { projectId: first, runId: 'two' };
    await admit(first, waiting.runId, 'another@1');
    await ledger.claim(waiting, 'executor', 45_000);
    const run = await ledger.settle(waiting, 'executor', {
      status: 'requires_action',
      action: {},
      state: {},
      usage: usage(1),
    });
    await expect(admit(first, 'three')).rejects.toMatchObject({
      detail: { reason: 'project-daily-runs', resetsAt: '2026-12-30T00:00:00.000Z' },
    });
    await admit(second, 'four');
    await expect(admit(third, 'five')).rejects.toMatchObject({
      detail: { reason: 'account-runs' },
    });
    expect((await ledger.answer(first, waiting.runId, run?.action?.id ?? '', {}))?.reserved).toBe(
      true,
    );
    await admit(free, 'unrelated');
    expect(await members.usage(first, ['agent.run@1'])).toMatchObject({
      account: {
        dailyRunLimit: 3,
        dailyUnitLimit: 150,
        capabilities: { 'agent.run@1': { runs: 2 }, 'another@1': { runs: 1 } },
      },
      sharedUsedUp: [],
    });
    advance(300);
    await admit(first, 'six');
  });

  it('subtracts outstanding unit holds across projects and releases only on settlement', async () => {
    const { first, second, third, ledger, admit } = await world();
    const ref = { projectId: first, runId: 'one' };
    await admit(first, ref.runId);
    await ledger.claim(ref, 'executor', 45_000);
    const run = await ledger.settle(ref, 'executor', {
      status: 'requires_action',
      action: {},
      state: {},
      usage: usage(90),
    });
    const answer = () => ledger.answer(first, ref.runId, run?.action?.id ?? '', {});
    const claim = async (projectId: string, runId: string) => {
      await admit(projectId, runId);
      return ledger.claim({ projectId, runId }, 'executor', 45_000);
    };
    expect((await claim(second, 'two'))?.allowance).toBe(50);
    expect((await claim(third, 'three'))?.allowance).toBe(10);
    await expect(answer()).rejects.toMatchObject({ detail: { reason: 'units-held' } });
    await ledger.settle({ projectId: second, runId: 'two' }, 'executor', {
      status: 'succeeded',
      usage: usage(5),
    });
    await answer();
    expect((await ledger.claim(ref, 'executor', 45_000))?.allowance).toBe(10);
  });

  it('keeps daily units independent from the free pool and denies re-entry after revocation', async () => {
    const { first, second, third, free, members, ledger, admit, finish, revoke } = await world();
    await finish(first, 'one', 100);
    await expect(admit(first, 'two')).rejects.toMatchObject({
      detail: { reason: 'project-units' },
    });
    await finish(second, 'three', 50);
    await expect(admit(third, 'four')).rejects.toMatchObject({
      detail: { reason: 'account-units' },
    });
    expect((await members.usage(free, ['agent.run@1']))?.sharedUsedUp).toEqual([]);
    await finish(free, 'free', 10);
    await admit(first, 'other', 'other@1');
    const ref = { projectId: first, runId: 'other' };
    await ledger.claim(ref, 'executor', 45_000);
    const run = await ledger.settle(ref, 'executor', {
      status: 'requires_action',
      action: {},
      state: {},
      usage: usage(1),
    });
    revoke();
    await expect(ledger.answer(first, ref.runId, run?.action?.id ?? '', {})).rejects.toMatchObject({
      detail: { reason: 'reservation-unavailable' },
    });
  });
});
