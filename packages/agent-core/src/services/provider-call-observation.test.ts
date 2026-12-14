import { describe, expect, it } from 'vitest';

import { ConversationAgent } from '../core/conversation-agent';
import { PROVIDER_CALL_EVENTS } from '../event-service/span-events';
import { createScriptedProvider } from '../testing/scripted-provider';
import {
  buildManagedRequestObservation,
  buildProviderCallObservation,
  readProviderCallObservation,
} from './provider-call-observation';

import type { IAgentConfig } from '../interfaces/agent';
import type { TProviderCallObservation } from '../interfaces/provider-call-observation';
import type { TProviderCallCost } from '../interfaces/provider-settlement';

const base = {
  callId: 'call-1',
  executionId: 'execution-1',
  conversationId: 'conversation-1',
  source: { kind: 'round', round: 2 } as const,
  startedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
  endedAtMs: Date.parse('2026-01-01T00:00:01.000Z'),
  outcome: 'success' as const,
};
const complete = { provenance: 'complete' as const, promptTokens: 1000, completionTokens: 200 };

const usage = { ...complete, totalTokens: 1200 };

describe('provider call observation', () => {
  it('reads back exactly what the builder produced', () => {
    const observations: TProviderCallObservation[] = [
      buildProviderCallObservation({
        ...base,
        disposition: 'invoked',
        providerId: 'provider',
        modelId: 'priced-model',
        usage,
        // 1000 * 3 + 200 * 15 micro-USD
        cost: { status: 'estimated', amountMicroUsd: 6000 },
        requestId: 'req_1',
      }),
      buildProviderCallObservation({ ...base, disposition: 'cache-hit' }),
      buildProviderCallObservation({ ...base, disposition: 'preflight-refused' }),
      buildProviderCallObservation({
        ...base,
        source: { kind: 'summary', round: 3 },
        outcome: 'failure',
        disposition: 'invoked',
        providerId: 'provider',
      }),
      buildManagedRequestObservation({
        executionId: 'execution-1',
        frameId: 'frame-1',
        providerId: 'managed',
        modelId: 'managed-model',
        usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 },
      }),
    ];
    for (const observation of observations) {
      expect(readProviderCallObservation(JSON.parse(JSON.stringify(observation)))).toEqual(
        observation,
      );
    }
    expect(observations[0]).toMatchObject({
      usage: { provenance: 'complete', totalTokens: 1200 },
      // 1000 * 3 + 200 * 15 micro-USD
      cost: { status: 'estimated', amountMicroUsd: 6000 },
      requestId: 'req_1',
    });
    expect(observations[3]).toMatchObject({
      usage: { provenance: 'absent' },
      cost: { status: 'unknown', reason: 'not-reported' },
    });
    expect(observations[4]).toMatchObject({
      callId: 'execution-1:frame-1',
      cost: { status: 'unknown', reason: 'not-reported' },
    });
  });

  it('states a charge the adapter reported in whole micro-USD, rounded up once', () => {
    const observed = (cost: TProviderCallCost | undefined) =>
      buildProviderCallObservation({
        ...base,
        disposition: 'invoked',
        providerId: 'provider',
        usage,
        ...(cost !== undefined && { cost }),
      });
    expect(observed({ status: 'billed', amountMicroUsd: 9150 })).toMatchObject({
      cost: { status: 'billed', amountMicroUsd: 9150 },
    });
    expect(observed({ status: 'unknown', reason: 'charge-unavailable' })).toMatchObject({
      cost: { status: 'unknown', reason: 'charge-unavailable' },
    });
    expect(observed({ status: 'unknown', reason: 'unit-unpriced' })).toMatchObject({
      cost: { status: 'unknown', reason: 'unit-unpriced' },
    });
    expect(observed(undefined)).toMatchObject({
      usage: { provenance: 'complete' },
      cost: { status: 'unknown', reason: 'not-reported' },
    });
  });

  it('carries the final cost of a call that did not succeed, and none when none was final', () => {
    const input = {
      ...base,
      outcome: 'interrupted' as const,
      disposition: 'invoked' as const,
      providerId: 'provider',
      usage,
    };
    expect(
      buildProviderCallObservation({ ...input, cost: { status: 'billed', amountMicroUsd: 5 } }),
    ).toMatchObject({ cost: { status: 'billed', amountMicroUsd: 5 } });
    expect(buildProviderCallObservation(input)).toMatchObject({
      cost: { status: 'unknown', reason: 'not-reported' },
    });
  });

  it.each([
    ['a fractional amount', { status: 'billed', amountMicroUsd: 1.5 }],
    ['a negative amount', { status: 'estimated', amountMicroUsd: -1 }],
    ['an amount past the safe integers', { status: 'billed', amountMicroUsd: 2 ** 60 }],
    ['an unknown status', { status: 'free', amountMicroUsd: 0 }],
    ['an unknown cost without a reason', { status: 'unknown' }],
    ['an unknown cost with an invented reason', { status: 'unknown', reason: 'because' }],
    ['no cost', undefined],
  ])('is not an observation when the cost has %s', (_name, cost) => {
    const observation = buildProviderCallObservation({
      ...base,
      disposition: 'invoked',
      providerId: 'provider',
      usage,
    });
    expect(readProviderCallObservation({ ...observation, cost })).toBeUndefined();
  });

  it('keeps a call ID that is not a UUID and drops IDs persistence would refuse', () => {
    const observation = buildProviderCallObservation({
      ...base,
      callId: 'call_not-a-uuid:7',
      disposition: 'cache-hit',
    });
    expect(readProviderCallObservation({ ...observation })).toMatchObject({
      callId: 'call_not-a-uuid:7',
    });
    const invoked = buildProviderCallObservation({
      ...base,
      disposition: 'invoked',
      providerId: 'provider',
      usage,
    });
    expect(readProviderCallObservation({ ...invoked, providerId: 'bad\u0007id' })).toBeUndefined();
    expect(
      readProviderCallObservation({ ...invoked, providerId: 'p'.repeat(129) }),
    ).toBeUndefined();
    expect(readProviderCallObservation({ ...invoked, providerId: 'p'.repeat(128) })).toBeDefined();
    expect(readProviderCallObservation({ ...invoked, modelId: 'bad\u0007' })).not.toHaveProperty(
      'modelId',
    );
  });

  it('rebuilds the value from validated fields, so an extra field never crosses the hop', () => {
    const observation = buildProviderCallObservation({ ...base, disposition: 'cache-hit' });
    expect(readProviderCallObservation({ ...observation, prompt: 'secret', round: 4 })).toEqual(
      observation,
    );
    expect(readProviderCallObservation({})).toBeUndefined();
    expect(
      readProviderCallObservation({ ...observation, source: { kind: 'round', round: 0 } }),
    ).toBeUndefined();
    expect(readProviderCallObservation({ ...observation, startedAt: 'yesterday' })).toBeUndefined();
  });

  it('is not an observation when usage claims to be complete but its counts disagree', () => {
    const observation = buildProviderCallObservation({
      ...base,
      disposition: 'invoked',
      providerId: 'provider',
      usage,
    });
    const claim = (usage: Record<string, unknown>) => ({ ...observation, usage });
    const counts = { promptTokens: 100, completionTokens: 50, totalTokens: 150 };
    expect(readProviderCallObservation(claim({ provenance: 'complete', ...counts }))).toBeDefined();
    expect(
      readProviderCallObservation(
        claim({ provenance: 'complete', ...counts, cacheReadTokens: 60, cacheWriteTokens: 41 }),
      ),
    ).toBeUndefined();
    expect(
      readProviderCallObservation(claim({ provenance: 'complete', ...counts, totalTokens: 151 })),
    ).toBeUndefined();
    expect(
      readProviderCallObservation(claim({ provenance: 'trusted', ...counts })),
    ).toBeUndefined();
  });

  it('reaches the run callback the caller passed, which a run never replaces', async () => {
    const scripted = createScriptedProvider([
      { text: 'answer', usage: { inputTokens: 10, outputTokens: 2, provenance: 'complete' } },
    ]);
    const agent = new ConversationAgent({
      name: 'observed',
      aiProviders: [scripted.provider],
      defaultModel: { provider: 'scripted-test-provider', model: 'm' },
      tools: [],
      plugins: [],
      logging: { level: 'silent', enabled: false },
    } as IAgentConfig);
    const received: Array<[string, Record<string, unknown>]> = [];
    const onExecutionEvent = (event: string, data: Record<string, unknown>) => {
      received.push([event, data]);
    };
    try {
      await agent.run('go', { onExecutionEvent });
    } finally {
      await agent.destroy();
    }
    const completions = received.filter(([event]) => event === PROVIDER_CALL_EVENTS.COMPLETED);
    expect(completions).toHaveLength(1);
    expect(readProviderCallObservation(completions[0]![1])).toMatchObject({
      kind: 'call',
      source: { kind: 'round', round: 1 },
      disposition: 'invoked',
      outcome: 'success',
      usage: { provenance: 'complete', promptTokens: 10, completionTokens: 2 },
    });
  });
});
