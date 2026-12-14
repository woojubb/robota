/**
 * The trace/cost read-model over a session record.
 *
 * `summarizeUsageBySource` produces per-source COST totals AND the span timeline, grouping
 *         sub-turn spans under their owning turn (asserting the grouping, not just span presence).
 * No cap-enforcement is added here (the reducer stays a pure read-model) — placement grep.
 */

import { readFileSync } from 'node:fs';

import { describe, it, expect } from 'vitest';

import { summarizeUsageBySource } from '../usage.js';

import type { IHistoryEntry } from '@robota-sdk/agent-core';
import type {
  ISpanEntry,
  IUsageObservation,
  IUsageSource,
} from '@robota-sdk/agent-interface/analytics';

let seq = 0;

function usageEntry(
  total: number,
  opts: { source?: IUsageSource; costUsd?: number } = {},
): IHistoryEntry<IUsageObservation> {
  seq += 1;
  const prompt = Math.round(total * 0.6);
  return {
    id: `usage-${seq}`,
    timestamp: new Date(1_700_000_000_000 + seq),
    category: 'event',
    type: 'usage-observation',
    data: {
      usageObservationId: `usage-${seq}`,
      outcome: 'success',
      ...(opts.source ? { source: opts.source } : {}),
      usage: {
        kind: 'exact',
        scope: 'turn',
        totalTokens: total,
        promptTokens: prompt,
        completionTokens: total - prompt,
        contextUsedTokens: total,
        contextMaxTokens: 200_000,
        contextUsedPercentage: 0,
        cost:
          opts.costUsd !== undefined
            ? { status: 'estimated', amountMicroUsd: Math.round(opts.costUsd * 1_000_000) }
            : { status: 'unknown', unpriced: 1 },
      },
    },
  };
}

function spanEntry(op: string, durationMs: number): IHistoryEntry<ISpanEntry> {
  seq += 1;
  return {
    id: `span-${seq}`,
    timestamp: new Date(1_700_000_000_000 + seq),
    category: 'event',
    type: 'span',
    data: { spanId: `span_${seq}`, op, durationMs },
  };
}

describe('cost-by-source + span timeline', () => {
  it('folds each turn cost per source and across the session', () => {
    const worker: IUsageSource = { scope: 'subagent', id: 'w1', label: 'worker 1' };
    const report = summarizeUsageBySource({
      id: 'sess-cost',
      history: [
        usageEntry(100, { costUsd: 0.01 }),
        usageEntry(200, { costUsd: 0.02 }),
        usageEntry(50, { source: worker, costUsd: 0.005 }),
      ],
    });

    expect(report.cost).toEqual({ status: 'estimated', amountMicroUsd: 35_000 });
    const main = report.bySource.find((s) => s.label === 'main thread');
    const w1 = report.bySource.find((s) => s.label === 'worker 1');
    expect(main?.cost).toEqual({ status: 'estimated', amountMicroUsd: 30_000 });
    expect(w1?.cost).toEqual({ status: 'estimated', amountMicroUsd: 5_000 });
  });

  it('sums the priced turns and counts the one that is unpriced', () => {
    const report = summarizeUsageBySource({
      id: 'sess-unpriced',
      history: [usageEntry(100, { costUsd: 0.01 }), usageEntry(200) /* unpriced */],
    });

    const folded = { status: 'estimated', amountMicroUsd: 10_000, unpriced: 1 };
    expect(report.cost).toEqual(folded);
    expect(report.bySource[0]?.cost).toEqual(folded);
  });

  it('groups sub-turn spans under their owning turn (the turn whose observation follows them)', () => {
    const report = summarizeUsageBySource({
      id: 'sess-trace',
      history: [
        spanEntry('read', 5),
        spanEntry('grep', 7),
        usageEntry(100, { costUsd: 0.01 }), // turn 0 boundary → owns read+grep
        spanEntry('edit', 3),
        usageEntry(120, { costUsd: 0.012 }), // turn 1 boundary → owns edit
        spanEntry('build', 40), // in-progress turn (no observation yet)
      ],
    });

    expect(report.timeline).toHaveLength(3);

    expect(report.timeline[0]).toMatchObject({ turnIndex: 0, totalDurationMs: 12 });
    expect(report.timeline[0]?.spans.map((s) => s.op)).toEqual(['read', 'grep']);

    expect(report.timeline[1]).toMatchObject({ turnIndex: 1, totalDurationMs: 3 });
    expect(report.timeline[1]?.spans.map((s) => s.op)).toEqual(['edit']);

    // trailing in-progress turn
    expect(report.timeline[2]?.spans.map((s) => s.op)).toEqual(['build']);
  });

  it('produces an empty timeline when the session has no span entries', () => {
    const report = summarizeUsageBySource({
      id: 'sess-nospan',
      history: [usageEntry(100, { costUsd: 0.01 })],
    });
    expect(report.timeline).toEqual([]);
  });
});

describe('analytics stays a pure read-model (no cap enforcement)', () => {
  it('never throws / halts on an arbitrarily large accumulated cost (pure read-model)', () => {
    const report = summarizeUsageBySource({
      id: 'sess-huge',
      history: [usageEntry(1_000_000, { costUsd: 9_999.99 })],
    });
    expect(report.cost).toEqual({ status: 'estimated', amountMicroUsd: 9_999_990_000 });
  });

  it('the reducer source imports no runtime plugin and enforces no budget (placement)', () => {
    const source = readFileSync(new URL('../usage.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('@robota-sdk/agent-plugin');
    // no enforcement authority here: this reducer only reads recorded cost
    expect(source).not.toMatch(/throw new .*budget/i);
  });
});
