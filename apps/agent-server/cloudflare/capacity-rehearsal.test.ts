import { createDataHost, type Ledger, Settlement, SqliteStorage } from '@robota-sdk/agent-platform';
import { createDurableObjectSqlExecutor } from '@robota-sdk/agent-platform/cloudflare';
import { expect, it } from 'vitest';

import { hostedResources } from '../src/resource-policy.js';
import { supply } from '../src/supply.js';
import rates from '../src/supply-rates.json' with { type: 'json' };
import { hostedAdmission, hostedLimits, memberCeilings, type TSupplyAssignment } from './limits.js';
import { standInStorage, startWorker } from './stand-in.js';

const sample = rates.examples;
const demand = Math.ceil(Math.max(...sample.completed) * (1 + sample.capacityMarginPercent / 100));
const peakDay = Math.ceil(demand / sample.days);
const dayMs = 86_400_000;
const gapMs = Math.floor(dayMs / (sample.peakArrivalFactor * peakDay));
const calls = sample.callsPerBaseRun + sample.searchExtraCalls;
const units = calls * (sample.inputTokens + sample.outputTokens);
const full = process.env.VITEST_CAPACITY_FULL === '1';

async function rehearsal(grant?: ReturnType<TSupplyAssignment>, bytes?: number) {
  const storage = standInStorage();
  const owner = 'a_' + 'x'.repeat(16);
  const assignment: TSupplyAssignment = (id) => (id === owner ? grant : undefined);
  const limits = hostedLimits({});
  let time = Date.UTC(2027, 0, 1);
  const records = new SqliteStorage(createDurableObjectSqlExecutor(storage));
  await records.transaction(async (tx) => {
    const createdAt = new Date(time).toISOString();
    await tx.putAccount({
      id: owner,
      email: 'rehearsal@example.org',
      role: 'member',
      status: 'active',
      createdAt,
      sessionVersion: 1,
    });
    if (grant === 'peak') return;
    // Isolated SQLite only. This is a synthetic receipt to cover 41,600 two-call runs with searches.
    const settlement = new Settlement(tx, { ...rates, version: rates.id }, createdAt);
    const fundedCents = rates.minimumTopUpUsdCents + 1_000 * rates.topUpIncrementUsdCents;
    await settlement.credit(owner, 'capacity-fixture', fundedCents);
    await settlement.setCap(owner, fundedCents);
  });
  const host = createDataHost({
    storage: records,
    resources:
      grant === 'peak'
        ? {
            ...hostedResources,
            supply: {
              ...supply,
              sponsoredMonthlyUsdCents: (id) => (id === owner ? 65000 : undefined),
            },
          }
        : hostedResources,
    gatewayTokens: ['test-gateway-00001'],
    executorTokens: ['test-executor-00001'],
    admission: hostedAdmission(limits, assignment, () => bytes ?? storage.sql.databaseSize),
    memberCeilings: memberCeilings(limits, assignment),
    clock: () => new Date(time),
  });
  return {
    storage,
    records,
    owner,
    directory: host.directory,
    ledger: host.ledger,
    project: async () => (await host.directory.createProject('test', {}, owner)).id,
    tick: (at: number) => {
      time = Date.UTC(2027, 0, 1) + at;
    },
  };
}

const submit = (projectId: string, runId: string) => ({
  projectId,
  runId,
  capability: 'agent.run@1',
  request: { input: 'public sample', reserved: true },
  requestDigest: runId,
});

it('routes a Worker submission by trusted directory identity through the gateway and RPC', async () => {
  const { storage, records, project, owner, directory } = await rehearsal();
  try {
    const reserved = await project();
    const free = await project();
    const delivered: string[] = [];
    const worker = startWorker(
      {
        SPONSORED_CAPACITY: JSON.stringify({
          ownerId: owner,
          projectId: reserved,
          tier: 'peak',
          monthlyUsdCents: 65000,
        }),
        EXECUTOR: { delivered },
      },
      storage,
    );
    const send = async (projectId: string) => {
      const { secret } = await directory.issueKey(projectId, 'fixture');
      const response = await worker.fetch('https://api.example/v1/runs/run-000001', {
        method: 'PUT',
        headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
        body: JSON.stringify({ capability: 'agent.run@1', request: { input: 'Hello' } }),
      });
      expect(response.status).toBe(202);
      expect(await response.json()).not.toHaveProperty('reserved');
      const report = await worker.fetch('https://api.example/v1/usage', {
        headers: { authorization: 'Bearer ' + secret },
      });
      expect(report.status).toBe(200);
      return report.json();
    };
    expect(await send(reserved)).toMatchObject({
      dailyUnitLimit: 20_000_000,
      maxConcurrentRuns: 6,
      dailyRunLimit: 2_000,
      admitted: { 'agent.run@1': { runs: 1, units: 0 } },
    });
    await records.transaction(async (tx) => {
      const ledger = new Settlement(tx, { ...rates, version: rates.id }, new Date().toISOString());
      expect(await ledger.find(owner, reserved, 'run-000001')).toMatchObject({ sponsored: true });
    });
    const ordinary = await send(free);
    expect(ordinary).toMatchObject({ dailyUnitLimit: 1_000_000 });
    expect(ordinary).not.toHaveProperty('admitted');
    expect(delivered).toEqual([
      expect.stringMatching(/^executor-[23]$/),
      expect.stringMatching(/^executor-[01]$/),
    ]);
  } finally {
    storage.close();
  }
});

it('keeps the original member limit without a host assignment and rejects unreviewed peak demand', async () => {
  for (const [grant, count] of [
    [undefined, 1],
    ['standard', 4],
  ] as const) {
    const { project, ledger, storage } = await rehearsal(grant);
    const id = await project();
    for (let n = 0; n < count; n++) await ledger.admit(submit(id, String(n)));
    await expect(ledger.admit(submit(id, 'overflow'))).rejects.toMatchObject({
      detail: { reason: 'project-runs' },
    });
    storage.close();
  }
});

it('stops new reserved work under storage pressure, leaving room for existing traffic', async () => {
  for (const grant of [undefined, 'peak'] as const) {
    const { project, ledger, storage } = await rehearsal(grant, 4_000_000_000);
    const admitted = ledger.admit(submit(await project(), 'first'));
    if (grant)
      await expect(admitted).rejects.toMatchObject({ detail: { reason: 'storage-pressure' } });
    else await expect(admitted).resolves.toMatchObject({ created: true });
    storage.close();
  }
});

const usage = {
  status: 'reported' as const,
  units,
  detail: {
    modelCall: calls,
    input: sample.inputTokens * calls,
    output: sample.outputTokens * calls,
    paidSearch: 1,
  },
};

async function startSample(ledger: Ledger, projectId: string, runId: string) {
  const admitted = await ledger.admit(submit(projectId, runId));
  const claim = await ledger.claim({ projectId, runId }, 'executor', 45_000);
  if (!admitted.run.reserved || (claim?.allowance ?? 0) < units)
    throw new Error('Missing reservation or insufficient allowance');
  const ref = { projectId, runId };
  const first = { input: sample.inputTokens, output: sample.outputTokens, modelCall: 1 };
  const boundary = { nextInputMax: first.input, nextOutputMax: first.output };
  const prior = first.input + first.output;
  await ledger.spending(ref, 'executor', { status: 'reported', units: 0, detail: boundary });
  await ledger.spending(ref, 'executor', {
    status: 'reported',
    units: prior,
    detail: { ...first, nextPaidSearch: 1 },
  });
  await ledger.spending(ref, 'executor', {
    status: 'reported',
    units: prior,
    detail: { ...first, paidSearch: 1, ...boundary },
  });
  return { ref, allowance: claim?.allowance ?? 0 };
}

it.each(['standard', 'peak'] as const)(
  'keeps every %s slot usable for a fresh burst after earlier spending',
  async (grant) => {
    const { project, ledger, storage } = await rehearsal(grant);
    const projectId = await project();
    const limits = rates.limits.prepaidTarget;
    const slots = grant === 'standard' ? limits.project.concurrent : limits.account.concurrent;
    let completed = 0;
    const finish = async (ref: { projectId: string; runId: string }) => {
      await ledger.settle(ref, 'executor', { status: 'succeeded', usage });
      completed++;
    };
    try {
      for (const starts of [0, 1143, 1480]) {
        while (completed < starts) {
          const { ref } = await startSample(ledger, projectId, String(completed));
          await finish(ref);
        }
        const remaining = limits.project.units - starts * units;
        const burst = [];
        for (let slot = 0; slot < slots; slot++)
          burst.push(await startSample(ledger, projectId, String(completed + slot)));
        expect(burst.reduce((sum, run) => sum + run.allowance, 0)).toBe(remaining);
        for (const { allowance } of burst)
          expect(allowance).toBeGreaterThanOrEqual(Math.floor(remaining / slots));
        await expect(ledger.admit(submit(projectId, 'overflow'))).rejects.toMatchObject({
          detail: { reason: 'project-runs' },
        });
        for (const { ref } of burst) await finish(ref);
      }
    } finally {
      storage.close();
    }
  },
);

// Keep a short peak in the regular suite. VITEST_CAPACITY_FULL=1 replays a full, accelerated month
// through real Durable Object SQLite transactions. No external model, search or payment calls.
it.for([
  ['standard', sample.occupancySeconds, 2],
  ['peak', 30, 6],
] as const)(
  'sustains the %s reservation for %i second segments',
  async ([grant, seconds, slots], { annotate }) => {
    const { project, owner, ledger, tick, storage, records } = await rehearsal(grant);
    const projectId = await project();
    const active: { runId: string; due: number }[] = [];
    let completed = 0;
    let peak = 0;
    const flush = async (at: number) => {
      while (active[0] && active[0].due <= at) {
        const next = active.shift()!;
        tick(next.due);
        const settled = await ledger.settle({ projectId, runId: next.runId }, 'executor', {
          status: 'succeeded',
          usage,
          // Measure the first day's retained payload with a four-byte/token fixture. Subsequent
          // days exercise the same unit load with compact bodies to bound CI memory.
          ...(completed < peakDay
            ? {
                state: 'x'.repeat(4 * units),
                result: 'y'.repeat(4 * sample.outputTokens),
              }
            : {}),
        });
        if (settled?.status !== 'succeeded') throw new Error('Segment did not settle');
        completed++;
      }
    };
    try {
      const initialSize = storage.sql.databaseSize;
      const count = full ? demand : 24;
      for (let i = 0; i < count; i++) {
        const at = Math.floor(i / peakDay) * dayMs + (i % peakDay) * gapMs;
        await flush(at);
        tick(at);
        const runId = String(i);
        await startSample(ledger, projectId, runId);
        active.push({ runId, due: at + seconds * 1_000 });
        peak = Math.max(active.length, peak);
        if (i === peakDay - 1) {
          await flush(dayMs);
          const day = (await ledger.usage(projectId)).capabilities['agent.run@1'];
          expect(day).toEqual({ runs: peakDay, units: peakDay * units });
          const growth = storage.sql.databaseSize - initialSize;
          expect(growth * rates.limits.retentionDays).toBeLessThan(4e9);
          await annotate(
            `Peak day had ${peakDay} starts, ${peak} concurrent, ${day?.units} units and ${growth} bytes retained`,
          );
        }
      }
      await flush(Infinity);
      expect(completed).toBe(count);
      expect(peak).toBe(slots);
      const statement = await ledger.statement(owner);
      expect(statement.amountDueUsdCents).toBe(0);
      expect(statement.budget.reservedPicoUsd).toBe('0');
      expect(statement.quote.unverified).toBe(0);
      if (grant === 'peak') {
        expect(statement.budget).toMatchObject({
          capUsdCents: 0,
          balancePicoUsd: '0',
          grossPicoUsd: '0',
        });
        const totals = await records.transaction((tx) =>
          tx.getSettlement(
            owner,
            'USD/' + JSON.stringify(['sponsorship', projectId, statement.month]),
          ),
        );
        expect(totals).toMatchObject({
          grossPicoUsd: statement.quote.grossPicoUsd,
          reservedPicoUsd: '0',
        });
      } else {
        expect(statement.budget.grossPicoUsd).toBe(statement.quote.grossPicoUsd);
      }
      expect(BigInt(statement.quote.grossPicoUsd)).toBe(14_546_400_000n * BigInt(count));
    } finally {
      storage.close();
    }
  },
);
