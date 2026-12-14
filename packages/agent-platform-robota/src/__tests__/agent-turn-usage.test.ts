import { ExecutionError } from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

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
      detail: { promptTokens: 120, completionTokens: 30 },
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
        detail: { promptTokens: 120, completionTokens: 30 },
        status: 'reported',
      },
    });
  });

  it('reports unknown usage when no call settled with counts', async () => {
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
    expect(thrown).toMatchObject({ usage: { units: 0, status: 'unknown' } });
  });
});
