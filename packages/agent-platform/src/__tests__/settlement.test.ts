import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../kernel/ids.js';
import { Backup } from '../application/backup.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { Settlement } from '../application/settlement.js';
import type { IRecordStorage } from '../application/ports.js';
import { STORAGES } from './storages.js';

const policy = {
  version: 'test',
  freeMonthlyUsdCents: 1000,
  minimumTopUpUsdCents: 10000,
  topUpIncrementUsdCents: 1000,
  alertsPercent: [70, 90, 100],
};
const december = '2026-12-31T23:59:59.999Z';
const january = '2027-01-01T00:00:00.000Z';
const pico = (cents: number) => String(cents * 1e10);
const request = (id: string, cents: number, projectId = 'p') => ({
  projectId,
  id,
  maximumPicoUsd: pico(cents),
  identity: 'digest-' + id,
});

async function open(
  store: IRecordStorage,
  sponsoredMonthlyUsdCents?: (ownerId: string, projectId: string) => number | undefined,
) {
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
    store.transaction((tx) =>
      work(new Settlement(tx, { ...policy, sponsoredMonthlyUsdCents }, at)),
    );
}

describe.each(STORAGES)('account settlement in %s', (_name, make) => {
  it('starts in USD without consuming old funds, caps or replay identities', async () => {
    const store = make();
    const run = await open(store);
    const receipt = 'credit/' + (await sha256Hex('deposit'));
    const oldWallet = {
      kind: 'wallet',
      balanceNanoKrw: '10000000000000',
      heldPaidNanoKrw: '1000000000',
      renewal: { version: 'previous', capKrw: 10000 },
    };
    const oldMonth = {
      kind: 'month',
      version: 'previous',
      month: '2026-12',
      freeMonthlyKrw: 1000,
      capKrw: 10000,
      recurring: true,
      grossNanoKrw: '0',
      reservedNanoKrw: '1001000000000',
      projects: [
        { projectId: 'p', capKrw: 10000, grossNanoKrw: '0', reservedNanoKrw: '1001000000000' },
      ],
    };
    const operation = JSON.stringify(['operation', 'p', 'old']);
    // Persist the wire shapes that predate the current storage types.
    await store.transaction(async (tx) => {
      await tx.putSettlement('a', 'wallet', oldWallet as never);
      await tx.putSettlement('a', '2026-12', oldMonth as never);
      await tx.putSettlement('a', operation, { kind: 'operation', status: 'held' } as never);
      await tx.putSettlement('a', receipt, {
        kind: 'credit',
        amountNanoKrw: '10000000000000',
      } as never);
      await tx.putSettlement('!receipts', receipt, { kind: 'receipt' });
    });
    expect(await run((s) => s.view('a'))).toMatchObject({
      version: policy.version,
      capUsdCents: 0,
      recurring: false,
      projects: [],
      grossPicoUsd: '0',
      reservedPicoUsd: '0',
      balancePicoUsd: '0',
      heldPaidPicoUsd: '0',
    });
    await expect(run((s) => s.credit('a', 'deposit', 10000))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    await expect(run((s) => s.refund('a', 'deposit'))).rejects.toMatchObject({ code: 'not_found' });
    await expect(run((s) => s.reserve('a', request('old', 10)))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    await run((s) => s.setCap('a', 2));
    await expect(run((s) => s.reserve('a', request('new', 1001)))).rejects.toMatchObject({
      detail: { reason: 'prepaid_balance' },
    });
    await store.transaction(async (tx) => {
      expect(await tx.getSettlement('a', 'wallet')).toEqual(oldWallet);
      expect(await tx.getSettlement('a', '2026-12')).toEqual(oldMonth);
    });
  });

  it('counts top-up steps from the minimum and accepts only safe whole cents', async () => {
    const store = make();
    await open(store);
    const terms = { ...policy, minimumTopUpUsdCents: 667, topUpIncrementUsdCents: 67 };
    const credit = (cents: number) =>
      store.transaction((tx) =>
        new Settlement(tx, terms, december).credit('a', String(cents), cents),
      );
    for (const invalid of [600, 667.5, 670, 733, Number.MAX_SAFE_INTEGER + 1])
      await expect(credit(invalid)).rejects.toMatchObject({ code: 'invalid_request' });
    expect((await credit(667)).balancePicoUsd).toBe('6670000000000');
    expect((await credit(734)).balancePicoUsd).toBe('14010000000000');
  });

  it('holds the last sponsored amount once, separately from other projects and the next UTC month', async () => {
    const run = await open(make(), (owner, project) =>
      owner === 'a' && project === 'p' ? 1200 : undefined,
    );
    await run((s) => s.reserve('a', request('personal', 1000, 'q')));
    const personal = await run((s) => s.view('a'));
    const attempts = await Promise.allSettled(
      ['one', 'two'].map((id) => run((s) => s.reserve('a', request(id, 1200)))),
    );
    const winners = attempts.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    expect(winners).toHaveLength(1);
    const { id } = winners[0]!;
    await run((s) => s.settle('a', 'p', id, null));
    await expect(
      run((s) => s.reserve('a', { ...request('extra', 0), maximumPicoUsd: '1' })),
    ).rejects.toMatchObject({ detail: { reason: 'sponsored_spend_cap', resetsAt: january } });
    await run((s) => s.reserve('a', request('next', 1200)), january);
    await run((s) => s.settle('a', 'p', id, pico(1200)), january);
    await run((s) => s.reverse('a', 'p', id), january);
    await expect(run((s) => s.reserve('a', request('extra', 1)), january)).rejects.toMatchObject({
      code: 'quota_exceeded',
    });
    expect(await run((s) => s.view('a', '2026-12'), january)).toEqual(personal);
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      grossPicoUsd: '0',
      reservedPicoUsd: '0',
    });
  });

  it('keeps a sponsorship bound to its original operation through reduction and revocation', async () => {
    let cap: number | undefined = 500;
    const run = await open(make(), () => cap);
    await run((s) => s.credit('a', 'personal', 10000));
    const personal = await run((s) => s.setCap('a', 10000));
    await run((s) => s.reserve('a', request('one', 300)));
    await run((s) => s.reserve('a', request('two', 200)));
    cap = 400;
    await expect(run((s) => s.adjust('a', 'p', 'one', pico(250)))).rejects.toMatchObject({
      detail: { reason: 'sponsored_spend_cap' },
    });
    await run((s) => s.adjust('a', 'p', 'one', pico(200)));
    cap = undefined;
    await expect(run((s) => s.adjust('a', 'p', 'one', pico(1)))).rejects.toMatchObject({
      code: 'quota_exceeded',
    });
    await run((s) => s.release('a', 'p', 'two'));
    const receipt = await run((s) => s.settle('a', 'p', 'one', pico(125)));
    expect(await run((s) => s.reserve('a', request('one', 300)))).toEqual(receipt);
    await expect(run((s) => s.reserve('a', request('one', 125)))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    cap = 400;
    await run((s) => s.reserve('a', request('three', 275)));
    await expect(run((s) => s.reserve('a', request('four', 1)))).rejects.toMatchObject({
      code: 'quota_exceeded',
    });
    expect(await run((s) => s.view('a'))).toEqual(personal);
  });

  it('shares free credit across projects and serializes simultaneous claims down to a picodollar', async () => {
    const run = await open(make());
    await run((s) => s.reserve('a', request('one', 700)));
    expect(await run((s) => s.view('a'))).toMatchObject({
      capUsdCents: 0,
      balancePicoUsd: '0',
      alertsPercent: [70],
    });
    const claims = await Promise.allSettled(
      ['p', 'q'].map((project) => run((s) => s.reserve('a', request('two', 300, project)))),
    );
    expect(claims.filter((c) => c.status === 'fulfilled')).toHaveLength(1);
    expect(await run((s) => s.view('a'))).toMatchObject({
      grossPicoUsd: '0',
      reservedPicoUsd: pico(1000),
      alertsPercent: [70, 90, 100],
    });
    await expect(
      run((s) => s.reserve('a', { ...request('third', 0), maximumPicoUsd: '1' })),
    ).rejects.toMatchObject({
      code: 'quota_exceeded',
      detail: { reason: 'spend_cap', resetsAt: january },
    });
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      month: '2027-01',
      reservedPicoUsd: '0',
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
      await run((s) => s.settle('a', 'p', id, pico(amount)));
    }
    expect(await run((s) => s.view('a'))).toMatchObject({
      paidRoundedUsdCents: 1,
      paidPicoUsd: pico(0.5),
      balancePicoUsd: pico(9999),
    });
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      capUsdCents: 0,
      freeMonthlyUsdCents: 1000,
      balancePicoUsd: pico(9999),
    });
    await expect(run((s) => s.reserve('a', request('new', 1001)), january)).rejects.toMatchObject({
      code: 'quota_exceeded',
    });
    await run((s) => s.setCap('a', 2, true));
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      capUsdCents: 2,
      recurring: true,
    });
  });
  it('keeps unknown evidence in its original month and prevents double spending across periods', async () => {
    const run = await open(make());
    await run((s) => s.credit('a', 'deposit', 10000));
    await run((s) => s.setCap('a', 10000, true));
    await run((s) => s.reserve('a', request('one', 11000)));
    await run((s) => s.settle('a', 'p', 'one', null));
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      balancePicoUsd: pico(10000),
      heldPaidPicoUsd: pico(10000),
    });
    await expect(run((s) => s.reserve('a', request('two', 1001)), january)).rejects.toMatchObject({
      code: 'quota_exceeded',
    });
    await run((s) => s.settle('a', 'p', 'one', pico(1020)), january);
    await run((s) => s.settle('a', 'p', 'one', pico(1020)), january);
    await expect(run((s) => s.settle('a', 'p', 'one', pico(1030)), january)).rejects.toMatchObject({
      code: 'run_conflict',
    });
    expect(await run((s) => s.view('a', '2026-12'), january)).toMatchObject({
      grossPicoUsd: pico(1020),
      reservedPicoUsd: '0',
    });
    expect(await run((s) => s.view('a'), january)).toMatchObject({
      grossPicoUsd: '0',
      heldPaidPicoUsd: '0',
      balancePicoUsd: pico(9980),
    });
    await run((s) => s.reverse('a', 'p', 'one'), january);
    await run((s) => s.reverse('a', 'p', 'one'), january);
    expect(await run((s) => s.view('a'), january)).toMatchObject({ balancePicoUsd: pico(10000) });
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
    expect((await run((s) => s.view('a'), january)).balancePicoUsd).toBe('0');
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
      capUsdCents: 0,
      balancePicoUsd: '0',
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
    await expect(run((s) => s.adjust('a', 'p', 'late', pico(21)), january)).rejects.toMatchObject({
      code: 'run_conflict',
    });
    const next = { ...policy, version: 'next', freeMonthlyUsdCents: 100 };
    await store.transaction(async (tx) => {
      const s = new Settlement(tx, next, january);
      expect(await s.view('a')).toMatchObject({ capUsdCents: 0, freeMonthlyUsdCents: 100 });
      expect(await s.view('a', '2026-12')).toMatchObject({
        capUsdCents: 10000,
        freeMonthlyUsdCents: 1000,
      });
      await s.settle('a', 'p', 'late', pico(20));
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
    await run((s) => s.adjust('a', 'p', 'id', pico(10)));
    await run((s) => s.reserve('a', request('id', 5)));
    await expect(run((s) => s.adjust('a', 'p', 'id', pico(11)))).rejects.toMatchObject({
      code: 'quota_exceeded',
      detail: { reason: 'project_spend_cap' },
    });
    await expect(
      run((s) => s.reserve('a', { ...request('id', 5), identity: 'different' })),
    ).rejects.toMatchObject({ code: 'run_conflict' });
    await expect(run((s) => s.settle('a', 'p', 'id', pico(11)))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    expect((await run((s) => s.view('a'))).projects).toMatchObject([
      { projectId: 'p', capUsdCents: 10, reservedPicoUsd: pico(10), alertsPercent: [70, 90, 100] },
    ]);
    await run((s) => s.release('a', 'p', 'id'));
    await run((s) => s.release('a', 'p', 'id'));
    await expect(run((s) => s.settle('a', 'p', 'id', pico(1)))).rejects.toMatchObject({
      code: 'run_conflict',
    });
    expect((await run((s) => s.view('a'))).reservedPicoUsd).toBe('0');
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
    await run((s) => s.settle('a', 'p', 'id', pico(1000)));
    expect((await run((s) => s.view('a'))).grossPicoUsd).toBe(pico(1000));
    await store.transaction((tx) => tx.deleteAccount('a'));
    await open(store);
    expect((await run((s) => s.view('a'))).grossPicoUsd).toBe('0');
  });
});
