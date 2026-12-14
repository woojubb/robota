/**
 * A persisted `agent`-kind background task result carrying `spendByModel` round-trips: the result
 * decoder declares every key it accepts, so a member missing from its allow-list would report the
 * very next load of the session as corrupt.
 */

import { describe, expect, it } from 'vitest';

import { decodeInteractiveSessionRecord } from '../session-record-codec/index.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

const SPEND = [
  {
    providerId: 'vendor',
    modelId: 'child-model',
    calls: 3,
    usageUnknown: 1,
    promptTokens: 300,
    completionTokens: 120,
    totalTokens: 420,
    cacheReadTokens: 50,
    cost: { status: 'billed', amountMicroUsd: 900, unpriced: 1 },
  },
  {
    providerId: 'vendor',
    modelId: 'other-model',
    calls: 1,
    usageUnknown: 0,
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    cost: { status: 'unknown', unpriced: 1 },
  },
] as const;

function record(spendByModel: unknown): unknown {
  const base: IInteractiveSessionRecord = {
    id: 'session-spend-1',
    cwd: '/work',
    createdAt: '2026-09-27T00:00:00.000Z',
    updatedAt: '2026-09-27T00:05:00.000Z',
    messages: [],
    backgroundTasks: [
      {
        id: 'task-agent-1',
        kind: 'agent',
        label: 'general-purpose',
        agentType: 'general-purpose',
        status: 'completed',
        mode: 'background',
        parentSessionId: 'session-spend-1',
        depth: 1,
        cwd: '/work',
        promptPreview: 'summarize',
        updatedAt: '2026-09-27T00:04:00.000Z',
        unread: true,
        result: { taskId: 'task-agent-1', kind: 'agent', output: 'done' },
      },
    ],
  };
  const json = JSON.parse(JSON.stringify(base)) as {
    backgroundTasks: { result: Record<string, unknown> }[];
  };
  json.backgroundTasks[0]!.result.spendByModel = spendByModel;
  return json;
}

describe('a persisted agent task result with spend by model', () => {
  it('decodes unchanged', () => {
    const outcome = decodeInteractiveSessionRecord(record(SPEND));
    expect(outcome.status).toBe('valid');
    if (outcome.status !== 'valid') return;
    expect(outcome.record.backgroundTasks?.[0]?.result).toMatchObject({ spendByModel: SPEND });
  });

  it('is reported corrupt when an entry is malformed', () => {
    const outcome = decodeInteractiveSessionRecord(
      record([{ ...SPEND[0], cost: { status: 'billed' } }]),
    );
    expect(outcome.status).toBe('corrupt');
  });
});
