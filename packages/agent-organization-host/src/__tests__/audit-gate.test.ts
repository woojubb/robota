import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrganizationNoEffect } from '../index.js';
import type { IOrganizationAction, IOrganizationAuditWriter } from '../index.js';
import { continuations, fixture, reached } from './fixtures.js';

const fixtures: ReturnType<typeof fixture>[] = [];
function setup() {
  const f = fixture();
  fixtures.push(f);
  return f;
}
function broker(
  f: ReturnType<typeof fixture>,
  record: IOrganizationAuditWriter['record'],
  execute: IOrganizationAction['execute'],
  timeMs = 1000,
) {
  return f.broker(
    [
      {
        resource: 'asset',
        operation: 'read',
        roles: ['operator'],
        requiresApproval: false,
        reserve: () => ({ tokens: 10, timeMs, costMicros: 10 }),
        execute,
      },
    ],
    { audit: { record } },
  );
}
afterEach(() => {
  for (const f of fixtures.splice(0)) f.cleanup();
});

describe('independent audit dispatch gate', () => {
  it('withholds an effect and its reservation when audit persistence cannot be confirmed', async () => {
    const f = setup();
    const execute = vi.fn(async () => ({
      value: 'done',
      usage: { tokens: 1, timeMs: 0, costMicros: 1 },
    }));
    const record = vi.fn(async () => {
      throw new Error('audit unavailable');
    });
    const b = broker(f, record, execute);
    const request = f.request({
      operation: { ...f.request().operation, parameters: { secret: 'SECRET_CANARY_WRITER' } },
    });
    await expect(b.apply(f.call(request))).rejects.toThrow('outcome-unknown');
    expect(execute).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalled();
    expect(JSON.stringify(record.mock.calls)).not.toContain('SECRET_CANARY_WRITER');
    expect(f.ledger.budgetState('global').held.tokens).toBe(10);
  });

  it('does not enter an effect after shutdown while a late audit acknowledgement arrives', async () => {
    const f = setup();
    const asked = Promise.withResolvers<void>();
    const acknowledgement = Promise.withResolvers<void>();
    const record = vi.fn<IOrganizationAuditWriter['record']>(async (event) => {
      if (event.phase !== 'dispatch') return;
      asked.resolve();
      await acknowledgement.promise;
    });
    const execute = vi.fn(async () => ({
      value: 'done',
      usage: { tokens: 1, timeMs: 0, costMicros: 1 },
    }));
    const b = broker(f, record, execute);
    const applied = b.apply(f.call(f.request()));
    await reached(asked.promise, applied);
    b.close();
    acknowledgement.resolve();
    await expect(applied).rejects.toThrow('outcome-unknown');
    await continuations();
    expect(execute).not.toHaveBeenCalled();
    expect(f.ledger.budgetState('global').held.tokens).toBe(10);
  });

  it('retains an executed effect as unknown when completion audit cannot be confirmed', async () => {
    const f = setup();
    const execute = vi.fn(async () => ({
      value: 'done',
      usage: { tokens: 1, timeMs: 0, costMicros: 1 },
    }));
    const record = vi.fn(async (event) => {
      if (event.phase === 'complete') throw new Error('completion audit unavailable');
    });
    const b = broker(f, record, execute);
    await expect(b.apply(f.call(f.request()))).rejects.toThrow('outcome-unknown');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(f.ledger.budgetState('global').held.tokens).toBe(10);
    expect(f.ledger.budgetState('global').spent.tokens).toBe(0);
  });

  it.each([
    ['dispatch', ['dispatch', 'unknown']],
    ['effect', ['dispatch', 'unknown']],
    ['complete', ['dispatch', 'complete', 'unknown']],
    ['rollback', ['dispatch', 'unknown']],
    ['refused', ['dispatch', 'refused']],
  ])(
    'records and settles no late outcome when the event loop stalls beyond the deadline during %s',
    async (stalled, phases) => {
      const f = setup();
      const during = (step: string) => {
        if (step === stalled) f.scheduler.stall(11);
      };
      const rollsBack = stalled === 'rollback' || stalled === 'refused';
      const execute = vi.fn(async () => {
        during(rollsBack ? 'rollback' : 'effect');
        const usage = { tokens: 1, timeMs: 0, costMicros: 1 };
        if (rollsBack) throw new OrganizationNoEffect('operation-conflict', usage);
        return { value: 'done', usage };
      });
      const record = vi.fn<IOrganizationAuditWriter['record']>(async (event) =>
        during(event.phase),
      );
      const b = broker(f, record, execute, 10);
      await expect(b.apply(f.call(f.request()))).rejects.toThrow('outcome-unknown');
      expect(execute).toHaveBeenCalledTimes(stalled === 'dispatch' ? 0 : 1);
      expect(record.mock.calls.map(([event]) => event.phase)).toEqual(phases);
      expect(f.ledger.budgetState('global').held.tokens).toBe(10);
    },
  );

  it('stops waiting for the record of an unknown outcome after one second', async () => {
    const f = setup();
    const asked = Promise.withResolvers<AbortSignal>();
    const record = vi.fn<IOrganizationAuditWriter['record']>(async (event, signal) => {
      if (event.phase === 'dispatch') throw new Error('audit unavailable');
      asked.resolve(signal!);
      await new Promise<never>(() => {});
    });
    const applied = broker(f, record, vi.fn(), 5000).apply(f.call(f.request()));
    const signal = await reached(asked.promise, applied);
    f.scheduler.advance(999);
    expect(signal.aborted).toBe(false);
    f.scheduler.advance(1);
    expect(signal.aborted).toBe(true);
    await expect(applied).rejects.toThrow('outcome-unknown');
    expect(f.ledger.budgetState('global').held.tokens).toBe(10);
  });
});
