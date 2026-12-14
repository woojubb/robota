import { describe, expectTypeOf, it } from 'vitest';

import type {
  IRunTraceTurn,
  IPersonalUsageReport,
  IPersonalUsageActivity,
  IPersonalUsageRequest,
  IPersonalUsageTotals,
  IUsageObservation,
  IUsageBySourceReport,
  IUsageSnapshot,
  IUsageSource,
  IUsageSourceTotals,
  TUsageCost,
} from '../index.js';

/**
 * The usage-contract assertions, kept beside the declarations they cover.
 *
 * `IUsageSnapshot` was asserted in `agent-interface/transport`'s `contracts.test.ts` beside
 * transport-adapter assertions; the rest were not asserted anywhere. Extracting the family was the
 * moment to notice that, so the four that had no assertion now have one.
 */
describe('analytics contract surface', () => {
  it('exports the per-turn usage snapshot', () => {
    expectTypeOf<IUsageSnapshot>().toHaveProperty('totalTokens');
    expectTypeOf<IUsageSnapshot>().toHaveProperty('cost');
  });

  it('attributes usage to an execution source', () => {
    expectTypeOf<IUsageSource>().toHaveProperty('scope');
    expectTypeOf<IUsageSource['scope']>().toEqualTypeOf<
      'main' | 'subagent' | 'background' | 'side' | 'command' | 'skill'
    >();
    expectTypeOf<IUsageSnapshot>().not.toHaveProperty('source');
    expectTypeOf<IUsageSourceTotals>().toHaveProperty('key');
    expectTypeOf<IUsageSourceTotals>().toHaveProperty('cost');
  });

  it('exports the run-trace read model that crosses the sidecar boundary', () => {
    expectTypeOf<IUsageBySourceReport>().toHaveProperty('bySource');
    expectTypeOf<IUsageBySourceReport>().toHaveProperty('timeline');
    expectTypeOf<IRunTraceTurn>().toHaveProperty('spans');
  });

  it('exports cross-session usage request, observation, and report contracts', () => {
    expectTypeOf<IPersonalUsageRequest>().toHaveProperty('period');
    expectTypeOf<IUsageObservation>().toHaveProperty('usageObservationId');
    expectTypeOf<IPersonalUsageReport>().toHaveProperty('daily');
    expectTypeOf<IPersonalUsageReport>().toHaveProperty('coverage');
    expectTypeOf<IPersonalUsageReport>().toHaveProperty('byActivity');
    expectTypeOf<IPersonalUsageActivity>().toHaveProperty('count');
  });

  it('counts what a total left unpriced, and carries a content-free first-seen timestamp per session', () => {
    expectTypeOf<IPersonalUsageReport>().toHaveProperty('sessionFirstSeen');
    expectTypeOf<IPersonalUsageTotals['cost']>().toEqualTypeOf<TUsageCost>();
  });
});
