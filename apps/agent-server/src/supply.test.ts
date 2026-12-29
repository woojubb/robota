import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { supply } from './supply.js';

it('publishes only the approved quote and keeps charge activation impossible', () => {
  const bytes = readFileSync(new URL('./supply-rates.json', import.meta.url));
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    '0d057da2b2acc242e687f8996340e6a4f11049a8c908019540a7946187e84ca0',
  );
  expect(supply.catalog).toEqual(JSON.parse(bytes.toString()));
  expect(supply.catalog).toMatchObject({
    liveBilling: false,
    chargeEffectiveFrom: null,
    automaticEnrollment: false,
  });
});

it('keeps attempts, partial cancellations and unresolved proof out of delivered work', () => {
  const usage = {
    units: 4,
    status: 'reported' as const,
    detail: { modelCall: 1, input: 4, paidSearch: 1, webLookupSearches: 3 },
  };
  expect(supply.measure('agent.run@1', usage, 'succeeded')).toEqual({
    quantities: { modelCall: 1, input: 4, paidSearch: 1 },
    incomplete: false,
  });
  expect(
    supply.measure(
      'agent.run@1',
      { ...usage, detail: { ...usage.detail, conflictingCalls: 1 } },
      'succeeded',
    ),
  ).toEqual({ incomplete: true, quantities: { paidSearch: 1 } });
  expect(
    supply.measure(
      'agent.run@1',
      { ...usage, detail: { modelCall: 1, unverifiedDeliveries: 1 } },
      'succeeded',
    ),
  ).toEqual({ incomplete: true, quantities: { modelCall: 1 } });
  expect(supply.measure('agent.run@1', usage, 'failed').quantities).toEqual({});
  expect(supply.measure('agent.run@1', usage, 'cancelled').quantities).toEqual({ paidSearch: 1 });
  expect(
    supply.measure('agent.run@1', { ...usage, detail: { unverifiedCalls: 1 } }, 'succeeded')
      .incomplete,
  ).toBe(true);
  expect(supply.measure('agent.run@1', { ...usage, detail: {} }, 'succeeded').incomplete).toBe(
    true,
  );
  expect(supply.application({ service: 'email', outcome: 'accepted' })).toEqual({
    quantities: { acceptedMessage: 1 },
    incomplete: false,
  });
  expect(supply.application({ service: 'email', outcome: 'unknown' }).incomplete).toBe(true);
  expect(supply.application({ service: 'scheduler', outcome: 'triggered' }).quantities).toEqual({
    scheduledOccurrence: 1,
  });
});

it('reserves one call at the highest input price for its possible tier', () => {
  expect(supply.ceiling({ nextInputMax: 100000, nextOutputMax: 32 })).toEqual({
    modelCall: 1,
    cacheWrite1h: 100000,
    output: 32,
  });
  expect(supply.ceiling({ nextInputMax: 100001, nextOutputMax: 32 })).toEqual({
    modelCall: 1,
    longCacheWrite1h: 100001,
    longOutput: 32,
  });
  expect(supply.ceiling({ nextUnbounded: 1 })).toBeNull();
});
