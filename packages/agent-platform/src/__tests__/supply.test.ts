import { expect, it, describe, vi } from 'vitest';
import { PlatformClient } from '../client/client.js';
import { RunWorker } from '../application/run-worker.js';
import { Ledger } from '../application/ledger.js';
import { Directory } from '../application/directory.js';
import { projectLimitsPolicy } from '../application/admission.js';
import { priceBook, type ISupplyPolicy } from '../domain/supply.js';
import { startHarness } from './helpers.js';
import { STORAGES } from './storages.js';

const month = '2026-12';
const version = 'catalog';
const clock = () => new Date('2026-12-31T23:59:59.000Z');
const supply: ISupplyPolicy = {
  catalog: {
    id: version,
    quoteEffectiveFrom: '2026-12-29',
    model: 'test',
    liveBilling: false,
    chargeEffectiveFrom: null,
    tax: 'excluded',
    currency: 'USD',
    freeMonthlyUsdCents: 100,
    monthlyBaseUsdCents: 0,
    minimumTopUpUsdCents: 10000,
    topUpIncrementUsdCents: 1000,
    defaultPaidSpendCapUsdCents: 0,
    automaticEnrollment: false,
    automaticOverage: false,
    automaticRecharge: false,
    alertsPercent: [70, 90, 100],
    longContext: { aboveInputTokensIncludingCache: 100000, allTokenRatesMultiplier: 5 },
    ratesUsdPerMillionTokens: { input: 0.25 },
    ratesUsdPerUnit: { delivery: 0.5 },
  },
  application: (event) => ({
    quantities: { delivery: 1 },
    incomplete: event.outcome === 'unknown',
  }),
  measure: (_cap, usage) => ({
    quantities: { delivery: usage.detail.delivered ?? usage.units },
    incomplete: usage.status === 'unknown',
  }),
  ceiling: (detail) => (detail.unbounded ? null : { delivery: detail.next ?? 0 }),
};
it('keeps fractional USD rates exact for a single token and every follow-up call', () => {
  const catalog = {
    ...supply.catalog,
    currency: 'USD' as const,
    ratesUsdPerMillionTokens: { input: 0.166667, output: 0.833333 },
    ratesUsdPerUnit: { paidSearch: 0.010667, tiny: 0.000001 },
  };
  const prices = priceBook(catalog);
  expect(prices.line('input', 1)).toBe(166667n);
  expect(prices.line('longOutput', 1)).toBe(4166665n);
  expect(prices.line('tiny', 1)).toBe(1_000_000n);
  expect(prices.total({ input: 1, output: 1, paidSearch: 1 })).toBe(10_668_000_000n);
  expect(() => priceBook({ ...catalog, currency: 'EUR' as 'USD' })).toThrow();
  for (const rate of [-1, NaN, Infinity, 0.0000001, 0.10000001]) {
    expect(() => priceBook({ ...catalog, ratesUsdPerUnit: { invalid: rate } })).toThrow();
  }
});

function browser(baseUrl: string) {
  let cookie = '';
  return new PlatformClient({
    baseUrl,
    fetch: (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('origin', baseUrl);
      if (cookie) headers.set('cookie', cookie);
      const response = await fetch(input, { ...init, headers });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      return response;
    }) as typeof fetch,
  });
}
it('publishes a quote, guards the monthly budget and never accepts project or operator money instructions', async () => {
  const h = await startHarness({ clock, resources: { supply } });
  try {
    const alice = browser(h.baseUrl);
    const bob = browser(h.baseUrl);
    expect(await alice.pricing()).toEqual(supply.catalog);
    await expect(alice.statement()).rejects.toMatchObject({ status: 401 });
    await alice.signUp('a@example.org', 'long-enough-password');
    await bob.signUp('b@example.org', 'long-enough-password');
    const p = await alice.createProject('one');
    const runner = h.client.withToken((await alice.issueKey(p.id, 'test')).secret);
    const change = { version, month, capUsdCents: 1000 };
    expect(await alice.setBudget(change)).toMatchObject({ capUsdCents: 1000, balancePicoUsd: '0' });
    expect(await alice.setBudget({ ...change, projectId: p.id })).toMatchObject({
      projects: [{ projectId: p.id, capUsdCents: 1000 }],
    });
    expect(await bob.statement(month)).toMatchObject({
      amountDueUsdCents: 0,
      liveBilling: false,
      budget: { capUsdCents: 0 },
      quote: { projects: [] },
    });
    await expect(bob.setBudget({ ...change, projectId: p.id })).rejects.toThrow();
    await expect(h.client.statement()).rejects.toMatchObject({ status: 403 });
    await expect(runner.setBudget(change)).rejects.toMatchObject({ status: 403 });
    for (const extra of [
      { month: '2026-11' },
      { version: 'stale' },
      { capKrw: 1000 },
      { capUsdCents: Number.MAX_SAFE_INTEGER + 1 },
      { liveBilling: true },
      { capUsdCents: 0.5 },
      { accountId: 'other' },
      { capUsdCents: -1 },
    ])
      await expect(alice.setBudget({ ...change, ...extra })).rejects.toMatchObject({ status: 400 });
    await expect(alice.statement('2026-11')).rejects.toMatchObject({ status: 400 });
    await expect(alice.statement('2027-01')).rejects.toMatchObject({ status: 400 });
    expect(await alice.statement()).toMatchObject({
      version,
      month,
      budget: { capUsdCents: 1000 },
      quote: { projects: [{ projectId: p.id }] },
    });
  } finally {
    await h.close();
  }
});

describe.each(STORAGES)('settlement boundaries on %s', (_name, make) => {
  async function world(claim = true, policy = supply) {
    const storage = make();
    const owner = 'owner';
    await storage.transaction((tx) =>
      tx.putAccount({
        id: owner,
        email: 'a@example.org',
        role: 'member',
        status: 'active',
        createdAt: clock().toISOString(),
        sessionVersion: 1,
      }),
    );
    const directory = new Directory(storage, clock);
    const projectId = (await directory.createProject('test', {}, owner)).id;
    const ledger = new Ledger(storage, {
      clock,
      resources: { supply: policy },
      admission: {
        ...projectLimitsPolicy,
        reserved: () => ({
          account: { runs: 10, units: 1000, concurrent: 2 },
          project: { runs: 10, units: 1000, concurrent: 2 },
        }),
      },
    });
    const ref = { projectId, runId: 'logical-operation' };
    const admit = () =>
      ledger.admit({ ...ref, capability: 'sample@1', request: {}, requestDigest: 'one' });
    await admit();
    if (claim) await ledger.claim(ref, 'worker', 60000);
    return { ledger, owner, ref, admit, directory };
  }

  it('estimates sponsored usage above the free credit without changing any customer balance or limit', async () => {
    const { ledger, owner, ref } = await world(true, {
      ...supply,
      sponsoredMonthlyUsdCents: () => 150,
    });
    const before = await ledger.statement(owner);
    await ledger.spending(ref, 'worker', { status: 'reported', units: 0, detail: { next: 3 } });
    await ledger.settle(ref, 'worker', {
      status: 'succeeded',
      result: {},
      usage: { status: 'reported', units: 3, detail: {} },
    });
    expect(await ledger.statement(owner)).toMatchObject({
      liveBilling: false,
      amountDueUsdCents: 0,
      budget: before.budget,
      quote: { grossPicoUsd: '1500000000000', netRoundedUsdCents: 50 },
    });
  });

  it('requires cancellation before deleting a project with a waiting or queued authorization', async () => {
    const { ledger, owner, ref, directory, admit } = await world(false);
    await expect(directory.removeProject(ref.projectId)).rejects.toMatchObject({
      code: 'run_conflict',
    });
    await ledger.claim(ref, 'worker', 60000);
    await ledger.spending(ref, 'worker', { status: 'reported', units: 0, detail: { next: 2 } });
    await ledger.settle(ref, 'worker', {
      status: 'requires_action',
      action: {},
      state: {},
      usage: { status: 'reported', units: 0, detail: {} },
    });
    await expect(directory.removeProject(ref.projectId)).rejects.toMatchObject({
      code: 'run_conflict',
    });
    expect((await ledger.statement(owner)).budget.reservedPicoUsd).toBe('1000000000000');
    await ledger.cancel(ref.projectId, ref.runId);
    await directory.removeProject(ref.projectId);
    await expect(admit()).rejects.toMatchObject({ code: 'not_found' });
    expect((await ledger.statement(owner)).budget.reservedPicoUsd).toBe('0');
  });
  it('preserves posted settlement after project deletion', async () => {
    const { ledger, owner, ref, directory } = await world();
    await ledger.spending(ref, 'worker', { status: 'reported', units: 0, detail: { next: 2 } });
    await ledger.settle(ref, 'worker', {
      status: 'succeeded',
      result: {},
      usage: { status: 'reported', units: 1, detail: {} },
    });
    await directory.removeProject(ref.projectId);
    expect((await ledger.statement(owner)).budget.grossPicoUsd).toBe('500000000000');
  });
  it('keeps the result but cannot confirm a tool delivery when its progress response goes missing', async () => {
    const { ledger, ref } = await world(false);
    vi.spyOn(ledger, 'progress').mockRejectedValueOnce(new Error('reply lost'));
    const worker = new RunWorker(
      ledger,
      [
        {
          capability: 'sample@1',
          isAvailable: () => true,
          async execute(_input, _signal, context) {
            await context.spending({ status: 'reported', units: 0, detail: { next: 1 } });
            const delivered = await context.report([{ type: 'tool_result' }]);
            return {
              result: { ok: true },
              usage: { status: 'reported', units: 0, detail: { delivered: Number(delivered) } },
            };
          },
        },
      ],
      { owner: 'fixture', leaseMs: 60000, heartbeatMs: 20000 },
    );
    await worker.runOnce(ref);
    expect(await ledger.get(ref.projectId, ref.runId)).toMatchObject({
      status: 'succeeded',
      usage: { detail: { delivered: 0 } },
    });
  });

  it.each([1, 2])(
    'rechecks a lower project cap before a smaller or equal reservation of %i',
    async (next) => {
      const { ledger, owner, ref } = await world();
      const spend = (value: number) =>
        ledger.spending(ref, 'worker', { status: 'reported', units: 0, detail: { next: value } });
      await spend(2);
      await ledger.setBudget(owner, { version, month, projectId: ref.projectId, capUsdCents: 0 });
      await expect(spend(next)).rejects.toMatchObject({ detail: { reason: 'project_spend_cap' } });
      await ledger.settle(ref, 'worker', {
        status: 'succeeded',
        result: {},
        usage: { status: 'reported', units: 1, detail: {} },
      });
      expect((await ledger.statement(owner)).budget).toMatchObject({
        grossPicoUsd: '500000000000',
        reservedPicoUsd: '0',
      });
    },
  );

  it('stops the worker before calling an outside service and releases its hold after refusal', async () => {
    const { ledger, owner, ref } = await world(false);
    let called = false;
    const worker = new RunWorker(
      ledger,
      [
        {
          capability: 'sample@1',
          isAvailable: () => true,
          async execute(_input, _signal, context) {
            await context.spending({ units: 0, status: 'reported', detail: { next: 3 } });
            called = true;
            return { result: {}, usage: { units: 3, status: 'reported', detail: {} } };
          },
        },
      ],
      { owner: 'worker', leaseMs: 60000, heartbeatMs: 20000 },
    );
    await worker.runOnce(ref);
    expect(called).toBe(false);
    expect(await ledger.get(ref.projectId, ref.runId)).toMatchObject({
      status: 'failed',
      error: { reason: 'spend_cap' },
    });
    expect((await ledger.statement(owner)).budget).toMatchObject({
      grossPicoUsd: '0',
      reservedPicoUsd: '0',
    });
  });
  it('does not reuse an authorization after a failed worker vanishes', async () => {
    const { ledger, owner, ref } = await world();
    await ledger.spending(ref, 'worker', { units: 0, status: 'reported', detail: { next: 2 } });
    await ledger.settle(ref, 'worker', {
      status: 'failed',
      usage: { units: 1, status: 'reported', detail: {} },
    });
    expect(
      await ledger.spending(ref, 'worker', { units: 0, status: 'reported', detail: { next: 2 } }),
    ).toBeUndefined();
    expect((await ledger.statement(owner)).budget).toMatchObject({
      grossPicoUsd: '0',
      reservedPicoUsd: '0',
    });
  });
  it('requires atomic permission before outside work, holds only the maximum and fences a replay after deletion', async () => {
    const { ledger, owner, ref, admit } = await world();
    const spend = (next: number) =>
      ledger.spending(ref, 'worker', { status: 'reported', units: 0, detail: { next } });
    await spend(2);
    await expect(spend(3)).rejects.toMatchObject({ code: 'quota_exceeded' });
    expect((await ledger.statement(owner)).budget.reservedPicoUsd).toBe('1000000000000');
    await ledger.settle(ref, 'worker', {
      status: 'succeeded',
      result: {},
      usage: { status: 'reported', units: 1, detail: {} },
    });
    await ledger.discard(ref.projectId, ref.runId);
    await expect(admit()).rejects.toMatchObject({ code: 'run_conflict' });
    expect(await ledger.statement(owner)).toMatchObject({
      amountDueUsdCents: 0,
      budget: { grossPicoUsd: '500000000000', reservedPicoUsd: '0' },
      quote: { grossPicoUsd: '500000000000', unverified: 0 },
    });
  });
  it('holds incomplete or excessive evidence and refuses unbounded work', async () => {
    const { ledger, owner, ref } = await world();
    await expect(
      ledger.spending(ref, 'worker', { status: 'reported', units: 0, detail: { unbounded: 1 } }),
    ).rejects.toMatchObject({ code: 'quota_exceeded' });
    await ledger.spending(ref, 'worker', { status: 'reported', units: 0, detail: { next: 1 } });
    await ledger.settle(ref, 'worker', {
      status: 'succeeded',
      result: {},
      usage: { status: 'unknown', units: 0, detail: {} },
    });
    expect(await ledger.statement(owner)).toMatchObject({
      budget: { grossPicoUsd: '0', reservedPicoUsd: '500000000000' },
      quote: { unverified: 1 },
    });
  });
});
