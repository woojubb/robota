import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  attestProviderBilledCost,
  calculateModelCost,
  registerModelPrices,
} from '@robota-sdk/agent-core';
import { summarizeUsageBySource } from '@robota-sdk/agent-session-analytics';
import { describe, expect, it, vi } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { InteractiveSession } from '../interactive-session.js';

import type {
  IAIProvider,
  IChatOptions,
  IRawProviderResponse,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type { ILivePromptTraceBatch } from '@robota-sdk/agent-interface/analytics';

/**
 * A provider that attests the charge its service debited: the streamed turn is charged `turnCharge`
 * (none when undefined) and every other call 0.25.
 */
function billedProvider(
  model: string,
  turnCharge: number | undefined,
  requests: (streamed: boolean) => void,
): IAIProvider {
  return {
    name: 'billed-test-provider',
    version: 'test',
    async chat(_messages: TUniversalMessage[], options?: IChatOptions): Promise<TUniversalMessage> {
      const streamed = options?.onTextDelta !== undefined;
      requests(streamed);
      const content = streamed ? 'Hello' : 'fixture-session';
      if (streamed) options.onTextDelta?.(content);
      const reply: TUniversalMessage = {
        id: `billed-${streamed ? 'turn' : 'title'}`,
        role: 'assistant',
        content,
        state: 'complete',
        timestamp: new Date(),
        metadata: {
          usageProvenance: 'complete',
          model,
          inputTokens: 2,
          outputTokens: 3,
          totalTokens: 5,
        },
      };
      return attestProviderBilledCost(reply, streamed ? (turnCharge ?? null) : 0.25);
    },
    async generateResponse(): Promise<IRawProviderResponse> {
      return { content: '' };
    },
    supportsTools: () => true,
    validateConfig: () => true,
  };
}

describe('InteractiveSession billed charges', () => {
  it.each([0.125, undefined])('records a streamed turn charged %s and its billed title once each', async (turnCharge) => {
    const model = 'billed-test-model';
    registerModelPrices({ id: model, inputPerMillion: 2.5, outputPerMillion: 10 });
    const cwd = mkdtempSync(join(tmpdir(), 'robota-billed-charge-'));
    const requests = vi.fn();
    const provider = billedProvider(model, turnCharge, requests);
    expect(calculateModelCost(model, 2, 3)).toBeGreaterThan(0);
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
      const turn = await session.submit('A private first prompt');
      await turn.completed;
      await vi.waitFor(() => expect(session.getName()).toBe('fixture-session'));

      expect(requests.mock.calls).toEqual([[true], [false]]);

      const usage = session.getSessionUsage();
      expect(usage[0]?.costUsd).toBe(turnCharge);
      expect(usage).toEqual([
        expect.objectContaining({
          completionTokens: 3,
          costStatus: turnCharge === undefined ? 'unknown' : 'estimated',
        }),
        expect.objectContaining({
          completionTokens: 3,
          costUsd: 0.25,
          source: { scope: 'tool', id: 'session-title', label: 'Session title' },
        }),
      ]);
      const history = session.getFullHistory();
      const report = summarizeUsageBySource({ id: 'fixture-session', history });
      expect(report.costUsd).toBe(0.25 + (turnCharge ?? 0));
      const recordedCost = {
        estimatedCostUsd: null,
        ...(turnCharge !== undefined && { billedCostUsd: turnCharge }),
      };
      const calls = history.filter((entry) => entry.type === 'provider-call-trace');
      expect(calls).toEqual([
        expect.objectContaining({
          data: expect.objectContaining(recordedCost),
        }),
      ]);
      expect(JSON.stringify(calls)).not.toMatch(/A private first prompt|Hello|fixture-session/);
      expect(enqueue).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          children: [expect.objectContaining({
            kind: 'provider',
            trace: expect.objectContaining(recordedCost),
          })],
        }),
      );
      const batch = enqueue.mock.calls[0]?.[0];
      expect(JSON.stringify(batch)).not.toMatch(/A private first prompt|Hello|fixture-session/);
      if (turnCharge === undefined) {
        expect(batch?.children[0]).not.toHaveProperty('trace.billedCostUsd');
      }
    } finally {
      await session.shutdown();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
