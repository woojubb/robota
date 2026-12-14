import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { summarizeUsageBySource } from '@robota-sdk/agent-session-analytics';
import { describe, expect, it, vi } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { InteractiveSession } from '../interactive-session.js';

import type { ILivePromptTraceBatch } from '@robota-sdk/agent-interface/analytics';

describe('InteractiveSession request-route estimates', () => {
  it.each([
    {
      cost: { status: 'estimated' as const, amountMicroUsd: 125_000 },
      costUsd: 0.125,
      traceEstimate: 0.125,
      costStatus: 'estimated',
    },
    {
      cost: { status: 'estimated' as const, amountMicroUsd: 0 },
      costUsd: 0,
      traceEstimate: 0,
      costStatus: 'estimated',
    },
    {
      cost: { status: 'unknown' as const, reason: 'no-rate' as const },
      costUsd: undefined,
      traceEstimate: null,
      costStatus: 'unknown',
    },
    {
      cost: { status: 'unknown' as const, reason: 'usage-incomplete' as const },
      costUsd: undefined,
      traceEstimate: null,
      costStatus: 'unknown',
    },
  ])('uses the stated cost $cost consistently for a turn and its trace', async ({
    cost, costUsd, traceEstimate, costStatus,
  }) => {
    const model = 'route-estimate-fixture';
    const cwd = mkdtempSync(join(tmpdir(), 'robota-route-estimate-'));
    const titleEstimate = 0.25;
    const usage = { inputTokens: 2_000, outputTokens: 3_000, provenance: 'complete' as const };
    const { provider, requests } = createScriptedProvider([
      { text: 'A fixture response', usage: { ...usage, cost } },
      {
        text: 'fixture-session',
        usage: { ...usage, cost: { status: 'estimated', amountMicroUsd: 250_000 } },
      },
    ]);
    const enqueue = vi.fn<(batch: ILivePromptTraceBatch) => void>();
    const session = new InteractiveSession({
      host: createTestFrameworkHost(),
      cwd,
      provider,
      model,
      bare: true,
      defaultTools: [],
      autoName: true,
      livePromptTrace: { enqueue },
    });

    try {
      const turn = await session.submit('A fixture prompt');
      await turn.completed;
      await vi.waitFor(() => expect(session.getName()).toBe('fixture-session'));

      const [turnUsage, titleUsage] = session.getSessionUsage();
      expect(turnUsage).toMatchObject({ costStatus, completionTokens: 3_000 });
      expect(turnUsage?.costUsd).toBe(costUsd);
      expect(titleUsage).toMatchObject({
        costStatus: 'estimated',
        costUsd: titleEstimate,
        source: { id: 'session-title' },
      });
      const history = session.getFullHistory();
      expect(summarizeUsageBySource({ id: 'fixture-session', history }).costUsd).toBe(
        titleEstimate + (costUsd ?? 0),
      );
      const calls = history.filter((entry) => entry.type === 'provider-call-trace');
      expect(calls).toHaveLength(1);
      expect(calls[0]?.data).toMatchObject({ estimatedCostUsd: traceEstimate });
      expect(calls[0]?.data).not.toHaveProperty('billedCostUsd');
      expect(enqueue).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          children: [expect.objectContaining({
            kind: 'provider',
            trace: expect.objectContaining({ estimatedCostUsd: traceEstimate }),
          })],
        }),
      );
      expect(enqueue.mock.calls[0]?.[0].children[0]).not.toHaveProperty('trace.billedCostUsd');
      expect(requests).toHaveLength(2);
    } finally {
      await session.shutdown();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('records no cost and accrues nothing for a provider off its vendor endpoint', async () => {
    // The provider states an unknown cost for an endpoint it cannot verify: the session must not
    // price the turn itself, so no run budget can accrue from it.
    const model = 'off-endpoint-fixture';
    const cwd = mkdtempSync(join(tmpdir(), 'robota-off-endpoint-'));
    const usage = {
      inputTokens: 2_000,
      outputTokens: 3_000,
      provenance: 'complete' as const,
      cost: { status: 'unknown' as const, reason: 'unverified-endpoint' as const },
    };
    const { provider } = createScriptedProvider([{ text: 'A fixture response', usage }]);
    const session = new InteractiveSession({
      host: createTestFrameworkHost(),
      cwd,
      provider,
      model,
      bare: true,
      defaultTools: [],
    });

    try {
      await (await session.submit('A fixture prompt')).completed;
      const [turnUsage] = session.getSessionUsage();
      expect(turnUsage).toMatchObject({ costStatus: 'unknown', completionTokens: 3_000 });
      expect(turnUsage?.costUsd).toBeUndefined();
      const summary = summarizeUsageBySource({
        id: 'off-endpoint',
        history: session.getFullHistory(),
      });
      expect(summary.costUsd ?? 0).toBe(0);
    } finally {
      await session.shutdown();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
