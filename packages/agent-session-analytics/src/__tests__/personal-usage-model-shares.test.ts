/**
 * A turn that moved to another model part-way carries each model's share; the per-model and
 * per-provider breakdowns charge each model only what it spent, while the totals stay whole.
 */

import { foldCosts } from '@robota-sdk/agent-core';
import { describe, expect, it } from 'vitest';

import { summarizePersonalUsage } from '../personal-usage.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

type TShare = Record<string, unknown>;

function splitTurn(shares: TShare[], cost: Record<string, unknown>): IInteractiveSessionRecord {
  return {
    id: 's1',
    cwd: '/fixture',
    createdAt: '2026-09-05T10:00:00.000Z',
    updatedAt: '2026-09-05T10:00:00.000Z',
    messages: [],
    history: [
      {
        id: 'e1',
        timestamp: new Date('2026-09-05T10:00:00.000Z'),
        category: 'event',
        type: 'usage-observation',
        data: {
          usageObservationId: 'obs-1',
          turnId: 'obs-1',
          outcome: 'success',
          modelShares: shares,
          usage: {
            kind: 'exact',
            scope: 'turn',
            totalTokens: 440,
            promptTokens: 400,
            completionTokens: 40,
            contextUsedTokens: 440,
            contextMaxTokens: 200_000,
            contextUsedPercentage: 0.2,
            cost,
          },
        },
      },
    ],
  };
}

const primary = {
  providerId: 'anthropic',
  modelId: 'claude-primary',
  promptTokens: 100,
  completionTokens: 10,
  totalTokens: 110,
};
const next = {
  providerId: 'openai',
  modelId: 'gpt-next',
  promptTokens: 300,
  completionTokens: 30,
  totalTokens: 330,
};

function report(record: IInteractiveSessionRecord) {
  return summarizePersonalUsage({
    request: { period: '7d', timezone: 'UTC' },
    now: new Date('2026-09-06T12:00:00.000Z'),
    records: [record],
    corruptSessionIds: [],
    unsupportedSessionIds: [],
  });
}

describe('summarizePersonalUsage with a turn split across models', () => {
  it('charges each model and provider its own tokens and cost', () => {
    const result = report(
      splitTurn(
        [
          { ...primary, cost: { status: 'estimated', amountMicroUsd: 10_000 } },
          { ...next, cost: { status: 'estimated', amountMicroUsd: 20_000 } },
        ],
        { status: 'estimated', amountMicroUsd: 30_000 },
      ),
    );

    expect(result.totals).toMatchObject({ turns: 1, totalTokens: 440 });
    const byModel = Object.fromEntries(result.byModel.map((row) => [row.key, row]));
    expect(byModel['gpt-next']).toMatchObject({
      turns: 1,
      totalTokens: 330,
      cost: { status: 'estimated', amountMicroUsd: 20_000 },
    });
    expect(byModel['claude-primary']).toMatchObject({
      turns: 1,
      totalTokens: 110,
      cost: { status: 'estimated', amountMicroUsd: 10_000 },
    });
    expect(result.byProvider.map((row) => [row.key, row.totalTokens])).toEqual([
      ['openai', 330],
      ['anthropic', 110],
    ]);
    expect(result.coverage.unknownModelObservations).toBe(0);
  });

  it('adds the by-model rows up to the total when one model is unpriced', () => {
    const result = report(
      splitTurn(
        [
          { ...primary, cost: { status: 'estimated', amountMicroUsd: 10_000 } },
          { ...next, cost: { status: 'unknown', unpriced: 1 } },
        ],
        { status: 'estimated', amountMicroUsd: 10_000, unpriced: 1 },
      ),
    );

    const byModel = Object.fromEntries(result.byModel.map((row) => [row.key, row]));
    expect(byModel['claude-primary']?.cost).toEqual({
      status: 'estimated',
      amountMicroUsd: 10_000,
    });
    expect(byModel['gpt-next']?.cost).toEqual({ status: 'unknown', unpriced: 1 });
    for (const rows of [result.byModel, result.byProvider]) {
      expect(foldCosts(rows.map((row) => row.cost))).toEqual(result.totals.cost);
    }
    expect(result.totals.cost).toEqual({
      status: 'estimated',
      amountMicroUsd: 10_000,
      unpriced: 1,
    });
  });
});
