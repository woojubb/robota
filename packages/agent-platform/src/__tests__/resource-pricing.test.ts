import { describe, expect, it } from 'vitest';
import type { IResourceReport, IResourceRow } from '../contracts/index.js';
import { previewResourceCharges } from '../domain/resource-pricing.js';

const meter = {
  source: 'platform',
  service: 'sample',
  action: 'produce',
  unit: 'item',
  outcome: 'succeeded',
} as const;
const rule = { ...meter, microUsd: 3, per: 2 };
const schedule = { version: 'example-v1', from: '2026-01-01', to: '2026-12-31', rates: [rule] };
const row: IResourceRow = { ...meter, quantity: 3, observations: 2, costMicroUsd: 1245 };
const report: IResourceReport = {
  projectId: 'one',
  from: '2026-01-01',
  to: '2026-01-31',
  rows: [row],
  costMicroUsd: 1245,
  costIncomplete: false,
};
describe('a rate preview without payment or allowance changes', () => {
  it('rounds once per aggregate, independent of observed spend', () => {
    const result = previewResourceCharges(report, schedule);
    expect(result).toMatchObject({
      projectId: 'one',
      version: 'example-v1',
      subtotalMicroUsd: 5,
      lines: [{ amountMicroUsd: 5 }],
    });
    expect(
      previewResourceCharges({ ...report, costMicroUsd: null, costIncomplete: true }, schedule),
    ).toEqual(result);
    expect(
      previewResourceCharges(report, { ...schedule, rates: [{ ...rule, microUsd: 0 }] })
        .subtotalMicroUsd,
    ).toBe(0);
    expect(report.costMicroUsd).toBe(1245);
  });
  it('keeps unspecified rates, other units, denied outcomes and unknown quantities out of the subtotal', () => {
    const rows: IResourceRow[] = [
      { ...row, source: 'application' },
      { ...row, unit: 'second' },
      { ...row, outcome: 'cancelled' },
      { ...row, quantity: null },
      { ...row, quantityIncomplete: true },
    ];
    expect(previewResourceCharges({ ...report, rows }, schedule)).toMatchObject({
      subtotalMicroUsd: null,
      lines: [
        { reason: 'no_rate' },
        { reason: 'no_rate' },
        { reason: 'no_rate' },
        { reason: 'incomplete' },
        { reason: 'incomplete' },
      ],
    });
  });
  it('rejects overlapping identities, fractional and unsafe rates and ranges spanning a version change', () => {
    for (const rates of [
      [rule, rule],
      [{ ...rule, microUsd: 0.5 }],
      [{ ...rule, per: 0 }],
      [{ ...rule, microUsd: Number.MAX_SAFE_INTEGER }],
    ]) {
      expect(() => previewResourceCharges(report, { ...schedule, rates })).toThrow();
    }
    expect(() => previewResourceCharges(report, { ...schedule, to: '2026-01-30' })).toThrow();
    expect(() => previewResourceCharges(report, { ...schedule, from: '2026-01-02' })).toThrow();
    expect(() => previewResourceCharges(report, { ...schedule, to: '2026-02-31' })).toThrow();
  });
});
