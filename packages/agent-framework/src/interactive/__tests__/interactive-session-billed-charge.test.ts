import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
import { sessionUsageRecords } from './session-usage-records.js';

/**
 * A provider that states the charge its service debited: the streamed turn is charged `turnCharge`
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
        metadata: { model },
      };
      const charge = streamed ? turnCharge : 0.25;
      options?.onSettlement?.({
        usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
        cost:
          charge === undefined
            ? { status: 'unknown', reason: 'charge-unavailable' }
            : { status: 'billed', amountMicroUsd: Math.round(charge * 1_000_000) },
      });
      return reply;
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
    const cwd = mkdtempSync(join(tmpdir(), 'robota-billed-charge-'));
    const requests = vi.fn();
    const provider = billedProvider(model, turnCharge, requests);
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
      const turn = await session.submit('A private first prompt');
      await turn.completed;
      expect(await named).toBe('fixture-session');

      expect(requests.mock.calls).toEqual([[true], [false]]);

      // A turn whose priced calls were all billed is recorded billed; one without a charge is an
      // unpriced part, not a figure.
      const turnCost =
        turnCharge === undefined
          ? { status: 'unknown' as const, unpriced: 1 }
          : { status: 'billed' as const, amountMicroUsd: 125_000 };
      const usage = sessionUsageRecords(session);
      expect(usage).toEqual([
        expect.objectContaining({ completionTokens: 3, cost: turnCost }),
        expect.objectContaining({
          completionTokens: 3,
          cost: { status: 'billed', amountMicroUsd: 250_000 },
          source: { scope: 'side', id: 'session-title', label: 'Session title' },
        }),
      ]);
      const history = session.getFullHistory();
      const report = summarizeUsageBySource({ id: 'fixture-session', history });
      expect(report.cost).toEqual(
        turnCharge === undefined
          ? { status: 'billed', amountMicroUsd: 250_000, unpriced: 1 }
          : { status: 'billed', amountMicroUsd: 375_000 },
      );
      const recordedCost = {
        usage: { provenance: 'complete', promptTokens: 2, completionTokens: 3, totalTokens: 5 },
        cost: turnCost,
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
    } finally {
      await session.shutdown();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
