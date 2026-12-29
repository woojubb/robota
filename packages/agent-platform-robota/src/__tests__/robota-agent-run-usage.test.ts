import { describe, expect, it } from 'vitest';

import { RobotaAgentRun } from '../robota-agent-run.js';

import type {
  IAIProvider,
  IChatOptions,
  TProviderCallCost,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type { IExecutionContext } from '@robota-sdk/agent-platform';

const context: IExecutionContext = {
  run: { projectId: 'p_test', runId: 'run-usage' },
  connection: async () => undefined,
  saveConnectionSecrets: async () => false,
  claimConnectionRenewal: async () => true,
  flagConnection: async () => undefined,
  spending: async () => undefined,
  report: async () => true,
};

type TStated = 'complete' | 'partial' | 'none';

/** A provider whose one reply counts tokens, stating them through the settlement port or not at all. */
function counting(stated: TStated): IAIProvider {
  return {
    name: 'counting',
    version: 'test',
    chat: async (_messages, options?: IChatOptions): Promise<TUniversalMessage> => {
      if (stated !== 'none')
        options?.onSettlement?.({
          usage: {
            promptTokens: 10,
            completionTokens: 5,
            totalTokens: 15,
            ...(stated === 'partial' ? { incomplete: true as const } : {}),
          },
          cost: { status: 'unknown', reason: 'no-rate' },
        });
      return {
        id: 'reply',
        role: 'assistant',
        content: 'Done.',
        state: 'complete',
        timestamp: new Date(),
      };
    },
    generateResponse: async () => ({ content: '' }),
    supportsTools: () => true,
    validateConfig: () => true,
  };
}

async function run(provider: IAIProvider) {
  const executor = new RobotaAgentRun({ createProvider: () => provider });
  const outcome = await executor.execute(
    {
      input: 'hi',
      model: 'a',
      tools: [],
      mcpServers: [],
      connections: [],
      maxModelCalls: 4,
    },
    new AbortController().signal,
    context,
  );
  return outcome;
}

describe('RobotaAgentRun model calls', () => {
  it('counts the units a provider stated completely', async () => {
    const outcome = await run(counting('complete'));
    expect(outcome).toMatchObject({ usage: { units: 15, status: 'reported' } });
  });

  it('waits for a charge that follows the reply, and records only what the provider billed', async () => {
    const charging = (cost: TProviderCallCost): IAIProvider => ({
      ...counting('complete'),
      chat: async (messages, options) =>
        counting('complete').chat(messages, {
          ...options,
          onSettlement: (statement) =>
            options?.onSettlement?.({
              ...statement,
              cost: { pending: Promise.resolve(cost), withinMs: 1_000 },
            }),
        }),
    });
    const detail = async (cost: TProviderCallCost) => (await run(charging(cost))).usage.detail;
    const tokens = { modelCalls: 1, promptTokens: 10, completionTokens: 5 };
    expect(await detail({ status: 'billed', amountMicroUsd: 37 })).toEqual({
      ...tokens,
      chargeMicroUsd: 37,
    });
    expect(await detail({ status: 'estimated', amountMicroUsd: 37 })).toEqual({
      ...tokens,
      unstatedCharges: 1,
    });
  });

  it.each(['none', 'partial'] as const)(
    'estimates the units of a reply whose provider stated its counts as %s, and says so',
    async (stated) => {
      const { usage } = await run(counting(stated));
      expect(usage.status).toBe('unknown');
      expect(usage.units).toBeGreaterThan(0);
      expect(usage.detail.estimatedUnits).toBe(usage.units);
    },
  );
});

describe('model authorization', () => {
  const supply = { model: 'a', longThreshold: 100000, contextWindow: 1000000 };
  const request = {
    input: 'hi',
    model: 'a',
    tools: [],
    mcpServers: [],
    connections: [],
    maxModelCalls: 4,
    maxOutputTokens: 300,
  };
  it('reserves the complete UTF-8 prompt before dispatch and replaces the reservation with the receipt', async () => {
    const events: string[] = [];
    const provider = counting('complete');
    const executor = new RobotaAgentRun({
      supply,
      createProvider: () => ({
        ...provider,
        chat: async (messages, options) => {
          events.push('called');
          return provider.chat(messages, {
            ...options,
            onSettlement: (statement) =>
              options?.onSettlement?.({
                ...statement,
                cost: { status: 'billed', amountMicroUsd: 10 },
              }),
          });
        },
      }),
    });
    const instructions = '\u2603'.repeat(5000);
    const { usage } = await executor.execute(
      { ...request, instructions },
      new AbortController().signal,
      {
        ...context,
        spending: async (candidate) => {
          events.push('reserved');
          expect(candidate.detail.nextInputMax).toBeGreaterThan(15000);
          expect(candidate.detail.nextInputMax).toBeLessThan(supply.longThreshold);
          expect(candidate.detail.nextOutputMax).toBe(300);
        },
      },
    );
    expect(events).toEqual(['reserved', 'called']);
    expect(usage.detail).toMatchObject({ input: 10, output: 5, modelCall: 1 });
    expect(usage.detail).not.toHaveProperty('nextInputMax');
  });

  it('flags an unsupported model before making any provider request', async () => {
    let called = false;
    const executor = new RobotaAgentRun({
      supply,
      createProvider: () => ({
        ...counting('complete'),
        chat: async () => {
          called = true;
          throw new Error('unexpected');
        },
      }),
    });
    const reservations: number[] = [];
    await expect(
      executor.execute({ ...request, model: 'other' }, new AbortController().signal, {
        ...context,
        spending: async (candidate) => {
          reservations.push(candidate.detail.nextUnbounded);
          throw new Error('no budget');
        },
      }),
    ).rejects.toThrow();
    expect(reservations).toEqual([1]);
    expect(called).toBe(false);
  });
});

describe('model receipts across an action wait', () => {
  const request = {
    model: 'a',
    input: 'hi',
    tools: [{ name: 'lookup', description: 'Look up', parameters: { type: 'object' } }],
    mcpServers: [],
    connections: [],
    maxModelCalls: 4,
  };
  const receiptId = 'provider-only-receipt';
  const answer = { toolResults: [{ toolCallId: 'tool', output: 'ok' }] };
  function execute(over: Partial<IExecutionContext>, wait: boolean, debit = 10, name = 'counting') {
    const executor = new RobotaAgentRun({
      supply: { model: 'a', longThreshold: 100000, contextWindow: 1000000 },
      createProvider: () => ({
        ...counting('complete'),
        name,
        chat: async (_messages, options): Promise<TUniversalMessage> => {
          options?.onSettlement?.({
            requestId: receiptId,
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
            cost: { status: 'billed', amountMicroUsd: debit },
          });
          return {
            id: 'reply',
            role: 'assistant',
            content: wait ? '' : 'Done.',
            timestamp: new Date(),
            state: 'complete',
            ...(wait
              ? {
                  toolCalls: [
                    {
                      id: 'tool',
                      type: 'function' as const,
                      function: { name: 'lookup', arguments: '{}' },
                    },
                  ],
                }
              : {}),
          };
        },
      }),
    });
    return executor.execute(request, new AbortController().signal, { ...context, ...over });
  }

  it('suppresses a redelivered receipt on another executor while retaining every attempt', async () => {
    const first = await execute({}, true);
    expect(first).toHaveProperty('action');
    expect(first.usage.detail).toMatchObject({ modelCall: 1, input: 10, output: 5 });
    const resumed = await execute({ state: structuredClone(first.state), answer }, true);
    expect(resumed.usage.detail).toEqual({
      modelCalls: 1,
      promptTokens: 10,
      completionTokens: 5,
      chargeMicroUsd: 10,
    });
    const final = await execute({ state: structuredClone(resumed.state), answer }, false);
    expect(final.usage.detail).toEqual(resumed.usage.detail);
    expect(final.state).not.toHaveProperty('modelReceipts');
    expect(JSON.stringify(first.state)).not.toContain(receiptId);
    expect(first.state).toMatchObject({
      modelReceipts: [
        [expect.stringMatching(/^[0-9a-f]{64}$/u), expect.stringMatching(/^[0-9a-f]{64}$/u)],
      ],
    });
  });

  it('marks changed charges on the same provider receipt as conflicting', async () => {
    const first = await execute({}, true);
    const resumed = await execute({ state: first.state, answer }, false, 11);
    expect(resumed.usage.detail).toEqual({
      modelCalls: 1,
      promptTokens: 10,
      completionTokens: 5,
      chargeMicroUsd: 11,
      unverifiedCalls: 1,
      conflictingCalls: 1,
    });
  });

  it('does not deduplicate across providers or a new run continuing the conversation', async () => {
    const first = await execute({}, true);
    const different = await execute({ state: first.state, answer }, false, 10, 'other');
    expect(different.usage.detail.modelCall).toBe(1);
    const next = await execute(
      { state: first.state, run: { ...context.run, runId: 'next-run' } },
      false,
    );
    expect(next.usage.detail.modelCall).toBe(1);
  });
});
