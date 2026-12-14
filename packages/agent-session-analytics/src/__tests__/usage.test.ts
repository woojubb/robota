/**
 * Source-attributed token-usage reducer.
 */

import { describe, it, expect } from 'vitest';

import { summarizeUsageBySource } from '../usage.js';

import type { IHistoryEntry } from '@robota-sdk/agent-core';
import type { IUsageObservation, IUsageSource } from '@robota-sdk/agent-interface/analytics';

let seq = 0;
function usageEntry(total: number, source?: IUsageSource): IHistoryEntry<IUsageObservation> {
  seq += 1;
  const prompt = Math.round(total * 0.6);
  const completion = total - prompt;
  return {
    id: `usage-${seq}`,
    timestamp: new Date(1_700_000_000_000 + seq),
    category: 'event',
    type: 'usage-observation',
    data: {
      usageObservationId: `usage-${seq}`,
      outcome: 'success',
      ...(source ? { source } : {}),
      usage: {
        kind: 'exact',
        scope: 'turn',
        totalTokens: total,
        promptTokens: prompt,
        completionTokens: completion,
        contextUsedTokens: total,
        contextMaxTokens: 200_000,
        contextUsedPercentage: 0,
        cost: { status: 'estimated', amountMicroUsd: 1_000 },
      },
    },
  };
}

function chatEntry(): IHistoryEntry {
  seq += 1;
  return { id: `c-${seq}`, timestamp: new Date(seq), category: 'chat', type: 'user' };
}

describe('summarizeUsageBySource', () => {
  it('attributes observations with no source to the main thread', () => {
    const report = summarizeUsageBySource({
      id: 'sess-1',
      history: [chatEntry(), usageEntry(100), usageEntry(50)],
    });
    expect(report.totalTokens).toBe(150);
    expect(report.bySource).toHaveLength(1);
    expect(report.bySource[0]).toMatchObject({
      label: 'main thread',
      totalTokens: 150,
      turns: 2,
      percentage: 100,
    });
    expect(report.topConsumer?.label).toBe('main thread');
  });

  it('breaks usage down by source and ranks the top consumer', () => {
    const report = summarizeUsageBySource({
      id: 'sess-2',
      history: [
        usageEntry(100), // main thread (no source)
        usageEntry(300, { scope: 'background', id: 'bg-1', label: 'HARNESS-AND-CI' }),
        usageEntry(100, { scope: 'subagent', id: 'a-1', label: 'reviewer' }),
        usageEntry(200, { scope: 'background', id: 'bg-1', label: 'HARNESS-AND-CI' }),
      ],
    });

    expect(report.totalTokens).toBe(700);
    // sorted desc: background bg-1 (500) > main (100) == subagent (100) [stable by insertion]
    expect(report.bySource[0]).toMatchObject({
      label: 'HARNESS-AND-CI',
      totalTokens: 500,
      turns: 2,
      percentage: 71.4,
    });
    expect(report.topConsumer?.source.id).toBe('bg-1');
    // the background task is correctly aggregated across its two turns under one key
    const keys = report.bySource.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('reads observations only: an entry in the old shape adds no tokens', () => {
    const old = { ...usageEntry(500), type: 'usage-summary' };
    const oldSource = usageEntry(500, { scope: 'tool', id: 'advisor' } as unknown as IUsageSource);
    const report = summarizeUsageBySource({
      id: 'sess-old',
      history: [old, oldSource, usageEntry(10)],
    });
    expect(report.totalTokens).toBe(10);
    expect(report.bySource).toHaveLength(1);
  });

  it('lists a side call under its own source and does not take it as a turn boundary', () => {
    const title: IUsageSource = { scope: 'side', id: 'session-title', label: 'Session title' };
    const report = summarizeUsageBySource({
      id: 'sess-side',
      history: [
        {
          id: 'span-1',
          timestamp: new Date(),
          category: 'event',
          type: 'span',
          data: { spanId: 's1', op: 'read', durationMs: 4 },
        },
        usageEntry(20, title),
        usageEntry(100),
      ],
    });
    expect(report.bySource.map((source) => source.key)).toEqual(['main:', 'side:session-title']);
    expect(report.totalTokens).toBe(120);
    // The span belongs to the main turn that follows, not to the side call recorded before it.
    expect(report.timeline).toHaveLength(1);
    expect(report.timeline[0]).toMatchObject({ source: { scope: 'main' }, totalDurationMs: 4 });
  });

  it('returns an empty breakdown when no usage was recorded', () => {
    const report = summarizeUsageBySource({ id: 'sess-3', history: [chatEntry()] });
    expect(report.totalTokens).toBe(0);
    expect(report.bySource).toEqual([]);
    expect(report.topConsumer).toBeUndefined();
  });
});

describe('summarizeUsageBySource with a child run that reported its spend by model', () => {
  it('counts the child calls it could not price, and the amount of those it could', () => {
    const child: IHistoryEntry<IUsageObservation> = {
      id: 'usage-child',
      timestamp: new Date(1_700_000_000_000),
      category: 'event',
      type: 'usage-observation',
      data: {
        usageObservationId: 'subagent_agent_1',
        outcome: 'success',
        source: { scope: 'subagent', id: 'agent_1' },
        modelShares: [
          {
            providerId: 'vendor',
            modelId: 'small',
            promptTokens: 20,
            completionTokens: 10,
            totalTokens: 30,
            cost: { status: 'billed', amountMicroUsd: 500 },
          },
          {
            providerId: 'vendor',
            modelId: 'large',
            promptTokens: 40,
            completionTokens: 10,
            totalTokens: 50,
            cost: { status: 'unknown', unpriced: 1 },
          },
        ],
        usage: {
          kind: 'exact',
          scope: 'turn',
          totalTokens: 80,
          promptTokens: 60,
          completionTokens: 20,
          contextUsedTokens: 0,
          cost: { status: 'billed', amountMicroUsd: 500, unpriced: 1 },
        },
      },
    };

    const report = summarizeUsageBySource({ id: 'sess-1', history: [usageEntry(100), child] });

    expect(report.cost).toEqual({ status: 'estimated', amountMicroUsd: 1_500, unpriced: 1 });
    expect(report.bySource.find((source) => source.label === 'subagent agent_1')?.cost).toEqual({
      status: 'billed',
      amountMicroUsd: 500,
      unpriced: 1,
    });
  });
});
