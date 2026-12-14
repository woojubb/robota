import { describe, expect, it } from 'vitest';

import { RobotaAgentRun } from '../robota-agent-run.js';

import type { IAIProvider, TUniversalMessage } from '@robota-sdk/agent-core';
import type { IExecutionContext } from '@robota-sdk/agent-platform';

const context: IExecutionContext = {
  run: { projectId: 'p_test', runId: 'run-usage' },
  connection: async () => undefined,
  saveConnectionSecrets: async () => false,
  claimConnectionRenewal: async () => true,
  flagConnection: async () => undefined,
  report: async () => true,
};

/** A provider whose one reply counts tokens, with or without the adapter attesting the counts. */
function counting(attested: boolean): IAIProvider {
  return {
    name: 'counting',
    version: 'test',
    chat: async (): Promise<TUniversalMessage> => ({
      id: 'reply',
      role: 'assistant',
      content: 'Done.',
      state: 'complete',
      timestamp: new Date(),
      metadata: {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        ...(attested ? { usageProvenance: 'complete' } : {}),
      },
    }),
    generateResponse: async () => ({ content: '' }),
    supportsTools: () => true,
    validateConfig: () => true,
  } as unknown as IAIProvider;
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
  it('counts the units an adapter attested', async () => {
    const outcome = await run(counting(true));
    expect(outcome).toMatchObject({ usage: { units: 15, status: 'reported' } });
  });

  it('reports unknown units for a reply whose counts no adapter attested', async () => {
    const outcome = await run(counting(false));
    expect(outcome).toMatchObject({ usage: { units: 0, status: 'unknown' } });
  });
});
