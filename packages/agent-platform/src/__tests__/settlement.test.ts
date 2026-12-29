import { describe, expect, it } from 'vitest';
import { Backup } from '../application/backup.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { Settlement } from '../application/settlement.js';
import type { IRecordStorage } from '../application/ports.js';
import { STORAGES } from './storages.js';

const policy = {
  version: 'test',
  freeMonthlyKrw: 1000,
  minimumTopUpKrw: 10000,
  topUpIncrementKrw: 1000,
  alertsPercent: [70, 90, 100],
};
const december = '2026-12-31T23:59:59.999Z';
const january = '2027-01-01T00:00:00.000Z';
const nano = (krw: number) => String(krw * 1e9);
const request = (id: string, krw: number, projectId = 'p') => ({
  projectId,
  id,
  maximumNanoKrw: nano(krw),
  identity: 'digest-' + id,
});

async function open(store: IRecordStorage) {
  await store.transaction(async (tx) => {
    await tx.putAccount({
      id: 'a',
      email: 'owner@example.org',
      role: 'member',
      status: 'active',
      createdAt: december,
      sessionVersion: 1,
    });
    for (const id of ['p', 'q', 'other']) {
      await tx.putProject({
        id,
        name: id,
        ownerId: id === 'other' ? 'different' : 'a',
        status: 'active',
        createdAt: december,
        limits: { maxConcurrentRuns: 1, dailyUnitLimit: 1000000 },
      });
    }
  });
  return <T>(work: (s: Settlement) => Promise<T>, at = december) =>
    store.transaction((tx) => work(new Settlement(tx, policy, at)));
}

describe.each(STORAGES)('account settlement in %s', (_name, make) => {
  it('shares free credit across projects and serializes simultaneous claims down to a nano-KRW', async () => {
    const run = await open(make());
    await run((s) => s.reserve('a', request('one', 700)));
    expect(await run((s) => s.view('a'))).toMatchObject({
      capKrw: 0,
      balanceNanoKrw: '0',
      alertsPercent: [70],
    });
    const claims = await Promise.allSettled(
      ['p', 'q'].map((project) => run((s) => s.reserve('a', request('two', 300, project)))),
    );
    expect(claims.filter((c) => c.status === 'fulfilled')).toHaveLength(1);
    expect(await run((s) => s.view('a'))).toMatchObject({
      grossNanoKrw: '0',
      reservedNanoKrw: nano(1000),
      alertsPercent: [70, 90, 100],
    });
    await expect(
      run((s) => s.reserve('a', { ...request('third', 0), maximumNanoKrw: '1' })),
    ).rejects.toMatchObject({
      code: 'quota_exceeded',
      detail: { reason: 'spend_cap', resetsAt: january },
    });
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      month: '2027-01',
      reservedNanoKrw: '0',
      alertsPercent: [],
    });
  });
  it('requires funding and explicit consent, carries balance only, and rounds the combined monthly net once', async () => {
    const run = await open(make());
    await run((s) => s.setCap('a', 1));
    await expect(run((s) => s.reserve('a', request('one', 1001)))).rejects.toMatchObject({
      code: 'quota_exceeded',
      detail: { reason: 'prepaid_balance' },
    });
    for (const amount of [0, 9000, 10001, 10000.5]) {
      await expect(run((s) => s.credit('a', 'deposit', amount))).rejects.toMatchObject({
        code: 'invalid_request',
      });
    }
    await run((s) => s.credit('a', 'deposit', 10000));
    await run((s) => s.credit('a', 'deposit', 10000));
    await expect(run((s) => s.credit('a', 'deposit', 11000))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    for (const [id, amount] of [
      ['base', 1000.25],
      ['fraction', 0.25],
    ] as const) {
      await run((s) => s.reserve('a', request(id, amount)));
      await run((s) => s.settle('a', 'p', id, nano(amount)));
    }
    expect(await run((s) => s.view('a'))).toMatchObject({
      paidRoundedKrw: 1,
      paidNanoKrw: nano(0.5),
      balanceNanoKrw: nano(9999),
    });
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      capKrw: 0,
      freeMonthlyKrw: 1000,
      balanceNanoKrw: nano(9999),
    });
    await expect(run((s) => s.reserve('a', request('new', 1001)), january)).rejects.toMatchObject({
      code: 'quota_exceeded',
    });
    await run((s) => s.setCap('a', 2, true));
    expect(await run((s) => s.view('a'), january)).toMatchObject({ capKrw: 2, recurring: true });
  });
  it('keeps unknown evidence in its original month and prevents double spending across periods', async () => {
    const run = await open(make());
    await run((s) => s.credit('a', 'deposit', 10000));
    await run((s) => s.setCap('a', 10000, true));
    await run((s) => s.reserve('a', request('one', 11000)));
    await run((s) => s.settle('a', 'p', 'one', null));
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      balanceNanoKrw: nano(10000),
      heldPaidNanoKrw: nano(10000),
    });
    await expect(run((s) => s.reserve('a', request('two', 1001)), january)).rejects.toMatchObject({
      code: 'quota_exceeded',
    });
    await run((s) => s.settle('a', 'p', 'one', nano(1020)), january);
    await run((s) => s.settle('a', 'p', 'one', nano(1020)), january);
    await expect(run((s) => s.settle('a', 'p', 'one', nano(1030)), january)).rejects.toMatchObject({
      code: 'run_conflict',
    });
    expect(await run((s) => s.view('a', '2026-12'), january)).toMatchObject({
      grossNanoKrw: nano(1020),
      reservedNanoKrw: '0',
    });
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      grossNanoKrw: '0',
      heldPaidNanoKrw: '0',
      balanceNanoKrw: nano(9980),
    });
    await run((s) => s.reverse('a', 'p', 'one'), january);
    await run((s) => s.reverse('a', 'p', 'one'), january);
    expect(await run((s) => s.view('a'), january)).toMatchObject({ balanceNanoKrw: nano(10000) });
  });
  it('blocks reusing a receipt after refund, account deletion, or submission from another account', async () => {
    const store = make();
    const run = await open(store);
    await store.transaction(async (tx) => {
      const account = await tx.getAccount('a');
      if (account) await tx.putAccount({ ...account, id: 'b', email: 'other@example.org' });
    });
    await run((s) => s.credit('a', 'receipt', 10000));
    await expect(run((s) => s.credit('b', 'receipt', 10000))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    await run((s) => s.setCap('a', 10000, true));
    await run((s) => s.reserve('a', request('held', 1000.25)));
    await run((s) => s.settle('a', 'p', 'held', null));
    await expect(run((s) => s.refund('a', 'receipt'))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    await expect(run((s) => s.reserve('a', request('next', 11000)), january)).rejects.toMatchObject(
      { code: 'quota_exceeded' },
    );
    await run((s) => s.release('a', 'p', 'held'), january);
    await run((s) => s.refund('a', 'receipt'), january);
    await run((s) => s.refund('a', 'receipt'), january);
    expect((await run((s) => s.view('a'), january)).balanceNanoKrw).toBe('0');
    await expect(run((s) => s.credit('a', 'receipt', 10000))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    await store.transaction((tx) => tx.deleteAccount('a'));
    await expect(run((s) => s.credit('b', 'receipt', 10000))).rejects.toMatchObject({
      code: 'run_conflict',
    });
  });
  it('separates directory restoration from prepaid balances and consent', async () => {
    const store = make();
    const run = await open(store);
    await run((s) => s.credit('a', 'receipt', 10000));
    await run((s) => s.setCap('a', 10000, true));
    const box = createSecretBox(`test:${btoa('x'.repeat(32))}`);
    const backup = await new Backup(store, box).export();
    const restored = make();
    await new Backup(restored, box).restore(backup);
    expect(
      await restored.transaction((tx) => new Settlement(tx, policy, december).view('a')),
    ).toMatchObject({
      capKrw: 0,
      balanceNanoKrw: '0',
      recurring: false,
    });
  });
  it('pins consent and identity to an immutable schedule, with timestamps only on changes', async () => {
    const store = make();
    const run = await open(store);
    expect(await run((s) => s.find('a', 'p', 'late'))).toBeUndefined();
    await run((s) => s.setCap('a', 10000, true));
    const prior = await run((s) => s.reserve('a', request('late', 20)));
    expect(prior).toMatchObject({ createdAt: december, updatedAt: december });
    await expect(run((s) => s.adjust('a', 'p', 'late', nano(21)), january)).rejects.toMatchObject({
      code: 'run_conflict',
    });
    const next = { ...policy, version: 'next', freeMonthlyKrw: 100 };
    await store.transaction(async (tx) => {
      const s = new Settlement(tx, next, january);
      expect(await s.view('a')).toMatchObject({ capKrw: 0, freeMonthlyKrw: 100 });
      expect(await s.view('a', '2026-12')).toMatchObject({ capKrw: 10000, freeMonthlyKrw: 1000 });
      await s.settle('a', 'p', 'late', nano(20));
    });
    const replay = await run(
      (s) => s.reserve('a', request('late', 20)),
      '2027-01-02T00:00:00.000Z',
    );
    expect(replay).toMatchObject({ status: 'settled', createdAt: december, updatedAt: january });
    expect(await run((s) => s.find('a', 'p', 'late'), january)).toEqual(replay);
  });
  it('adjusts the cumulative maximum, protects project limits, and fences released identities', async () => {
    const run = await open(make());
    await run((s) => s.setCap('a', 10, false, 'p'));
    await run((s) => s.reserve('a', request('id', 5)));
    await run((s) => s.adjust('a', 'p', 'id', nano(10)));
    await run((s) => s.reserve('a', request('id', 5)));
    await expect(run((s) => s.adjust('a', 'p', 'id', nano(11)))).rejects.toMatchObject({
      code: 'quota_exceeded',
      detail: { reason: 'project_spend_cap' },
    });
    await expect(
      run((s) => s.reserve('a', { ...request('id', 5), identity: 'different' })),
    ).rejects.toMatchObject({ code: 'run_conflict' });
    await expect(run((s) => s.settle('a', 'p', 'id', nano(11)))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    expect((await run((s) => s.view('a'))).projects).toMatchObject([
      { projectId: 'p', capKrw: 10, reservedNanoKrw: nano(10), alertsPercent: [70, 90, 100] },
    ]);
    await run((s) => s.release('a', 'p', 'id'));
    await run((s) => s.release('a', 'p', 'id'));
    await expect(run((s) => s.settle('a', 'p', 'id', nano(1)))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    expect((await run((s) => s.view('a'))).reservedNanoKrw).toBe('0');
  });
  it('isolates accounts, rolls back a failed claim, and retains settlement through project deletion only', async () => {
    const store = make();
    const run = await open(store);
    await expect(run((s) => s.reserve('a', request('foreign', 1, 'other')))).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(
      run(async (s) => {
        await s.reserve('a', request('id', 999));
        throw new Error('aborted claim');
      }),
    ).rejects.toThrow('aborted claim');
    await run((s) => s.reserve('a', request('id', 1000)));
    await store.transaction((tx) => tx.deleteProject('p'));
    await run((s) => s.settle('a', 'p', 'id', nano(1000)));
    expect((await run((s) => s.view('a'))).grossNanoKrw).toBe(nano(1000));
    await store.transaction((tx) => tx.deleteAccount('a'));
    await open(store);
    expect((await run((s) => s.view('a'))).grossNanoKrw).toBe('0');
  });
});
