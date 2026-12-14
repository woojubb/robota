import { describe, expect, it } from 'vitest';

import { RobotaAgentRun } from '../robota-agent-run.js';

import type { IAIProvider, IChatOptions, TUniversalMessage } from '@robota-sdk/agent-core';
import type { IExecutionContext } from '@robota-sdk/agent-platform';

const context: IExecutionContext = {
  run: { projectId: 'p_test', runId: 'run-usage' },
  connection: async () => undefined,
  saveConnectionSecrets: async () => false,
  claimConnectionRenewal: async () => true,
  flagConnection: async () => undefined,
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

  it('reports unknown units for a reply whose provider stated no counts', async () => {
    const outcome = await run(counting('none'));
    expect(outcome).toMatchObject({ usage: { units: 0, status: 'unknown' } });
  });

  it('reports unknown units for counts the provider stated as incomplete', async () => {
    const outcome = await run(counting('partial'));
    expect(outcome).toMatchObject({ usage: { units: 0, status: 'unknown' } });
  });
});
