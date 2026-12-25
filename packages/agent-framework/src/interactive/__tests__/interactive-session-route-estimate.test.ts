import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { summarizeUsageBySource } from '@robota-sdk/agent-session-analytics';
import { describe, expect, it, vi } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { InteractiveSession } from '../interactive-session.js';

import type { ILivePromptTraceBatch } from '@robota-sdk/agent-interface/analytics';
import { sessionUsageRecords } from './session-usage-records.js';

describe('InteractiveSession request-route estimates', () => {
  it.each([
    {
      cost: { status: 'estimated' as const, amountMicroUsd: 125_000 },
      turnCost: { status: 'estimated' as const, amountMicroUsd: 125_000 },
    },
    {
      cost: { status: 'estimated' as const, amountMicroUsd: 0 },
      turnCost: { status: 'estimated' as const, amountMicroUsd: 0 },
    },
    {
      cost: { status: 'unknown' as const, reason: 'no-rate' as const },
      turnCost: { status: 'unknown' as const, unpriced: 1 },
    },
    {
      cost: { status: 'unknown' as const, reason: 'usage-incomplete' as const },
      turnCost: { status: 'unknown' as const, unpriced: 1 },
    },
  ])('uses the stated cost $cost consistently for a turn and its trace', async ({
    cost, turnCost,
  }) => {
    const model = 'route-estimate-fixture';
    const cwd = mkdtempSync(join(tmpdir(), 'robota-route-estimate-'));
    const titleEstimate = 250_000;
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
      const named = new Promise<string>((resolve) => {
        session.on('session_renamed', ({ name }) => resolve(name));
      });
      const turn = await session.submit('A fixture prompt');
      await turn.completed;
      expect(await named).toBe('fixture-session');

      const [turnUsage, titleUsage] = sessionUsageRecords(session);
      expect(turnUsage).toMatchObject({ cost: turnCost, completionTokens: 3_000 });
      expect(titleUsage).toMatchObject({
        cost: { status: 'estimated', amountMicroUsd: titleEstimate },
        source: { id: 'session-title' },
      });
      const history = session.getFullHistory();
      const total = summarizeUsageBySource({ id: 'fixture-session', history }).cost;
      expect(total.status).toBe('estimated');
      expect(total).toMatchObject({
        amountMicroUsd: titleEstimate + (turnCost.status === 'unknown' ? 0 : turnCost.amountMicroUsd),
      });
      const calls = history.filter((entry) => entry.type === 'provider-call-trace');
      expect(calls).toHaveLength(1);
      expect(calls[0]?.data).toMatchObject({ cost: turnCost });
      expect(enqueue).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          children: [expect.objectContaining({
            kind: 'provider',
            trace: expect.objectContaining({ cost: turnCost }),
          })],
        }),
      );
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
      const [turnUsage] = sessionUsageRecords(session);
      expect(turnUsage).toMatchObject({
        cost: { status: 'unknown', unpriced: 1 },
        completionTokens: 3_000,
      });
      const summary = summarizeUsageBySource({
        id: 'off-endpoint',
        history: session.getFullHistory(),
      });
      expect(summary.cost).toEqual({ status: 'unknown', unpriced: 1 });
    } finally {
      await session.shutdown();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
