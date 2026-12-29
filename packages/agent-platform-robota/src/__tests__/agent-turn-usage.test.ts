import { ExecutionError } from '@robota-sdk/agent-platform';
import { describe, expect, it, vi } from 'vitest';

import { RobotaAgentTurn } from '../index.js';

import type { IAIProvider, IChatOptions, TUniversalMessage } from '@robota-sdk/agent-core';

/** A provider whose one reply states its tokens through the settlement port, then runs `afterSettled`. */
function statesTokens(afterSettled: () => void = () => undefined): IAIProvider {
  return {
    name: 'stub',
    version: 'test',
    chat: async (_messages, options?: IChatOptions): Promise<TUniversalMessage> => {
      options?.onSettlement?.({
        usage: { promptTokens: 120, completionTokens: 30, totalTokens: 150 },
        cost: { status: 'unknown', reason: 'no-rate' },
      });
      afterSettled();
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

describe('agent.turn@1 usage', () => {
  it('reports the tokens a completed turn’s settled call stated', async () => {
    const turn = new RobotaAgentTurn({ createProvider: () => statesTokens() });
    const outcome = await turn.execute({ input: 'hi', model: 'a' }, new AbortController().signal);
    expect(outcome.usage).toEqual({
      units: 150,
      detail: { modelCalls: 1, promptTokens: 120, completionTokens: 30, unstatedCharges: 1 },
      status: 'reported',
    });
  });

  it('reports the tokens of a cancelled run from the calls that settled', async () => {
    const cancel = new AbortController();
    const turn = new RobotaAgentTurn({ createProvider: () => statesTokens(() => cancel.abort()) });

    const thrown = await turn
      .execute({ input: 'hi', model: 'a' }, cancel.signal)
      .catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(ExecutionError);
    expect(thrown).toMatchObject({
      code: 'cancelled',
      usage: {
        units: 150,
        detail: { modelCalls: 1, promptTokens: 120, completionTokens: 30, unstatedCharges: 1 },
        status: 'reported',
      },
    });
  });

  it('fails an input the model cannot hold, without calling it', async () => {
    const provider = { ...statesTokens(), modelLimits: () => ({ contextWindow: 100 }) };
    const chat = vi.spyOn(provider, 'chat');
    const turn = new RobotaAgentTurn({ createProvider: () => provider });
    const thrown = await turn
      .execute({ input: 'word '.repeat(1_000), model: 'a' }, new AbortController().signal)
      .catch((error: unknown) => error);
    expect(thrown).toMatchObject({ code: 'failed', reason: 'agent.turn/input-too-long' });
    expect(chat).not.toHaveBeenCalled();
  });

  it('estimates the usage of a call that settled without counts, and says so', async () => {
    const turn = new RobotaAgentTurn({
      createProvider: () => ({
        ...statesTokens(),
        chat: async () => {
          throw new Error('provider unreachable');
        },
      }),
    });
    const thrown = await turn
      .execute({ input: 'hi', model: 'a' }, new AbortController().signal)
      .catch((error: unknown) => error);
    expect(thrown).toMatchObject({
      usage: { units: 1, detail: { estimatedUnits: 1, unstatedCharges: 1 }, status: 'unknown' },
    });
  });
});

it('reserves the actual session call and withholds an unknown provider charge', async () => {
  const supply = { model: 'a', longThreshold: 100000, contextWindow: 1000000 };
  const order: string[] = [];
  const turn = new RobotaAgentTurn({
    supply,
    createProvider: () => statesTokens(() => order.push('called')),
  });
  const reservations: number[] = [];
  const { usage } = await turn.execute(
    { input: 'hi', model: 'a', maxOutputTokens: 200 },
    new AbortController().signal,
    {
      spending: async (candidate) => {
        order.push('reserved');
        reservations.push(candidate.detail.nextOutputMax);
      },
    },
  );
  expect(order).toEqual(['reserved', 'called']);
  expect(reservations).toEqual([200]);
  expect(usage.detail).toMatchObject({ unverifiedCalls: 1, modelCalls: 1, unstatedCharges: 1 });
  expect(usage.detail).not.toHaveProperty('nextOutputMax');
});
