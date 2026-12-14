import { describe, expect, it, vi } from 'vitest';

import { createInProcessSubagentRunner } from '../in-process-subagent-runner.js';
import { createChildSpendCollector } from '../child-spend.js';
import { invokedCall } from '../../interactive/__tests__/report-provider-call.js';
import { createChildRunUsageEntry } from '../../interactive/interactive-session-usage-observation.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

import type { IInProcessSubagentRunnerDeps } from '../in-process-subagent-runner.js';
import type { IAgentDefinition } from '../../agents/agent-definition-types.js';
import type { IAIProvider, IChatOptions, TUniversalMessage } from '@robota-sdk/agent-core';
import type { ISubagentJobStart } from '@robota-sdk/agent-executor';

const DEFINITION: IAgentDefinition = {
  name: 'worker',
  description: 'Worker',
  systemPrompt: 'Work',
};

function providerBilling(amountMicroUsd: number): IAIProvider {
  return {
    name: 'vendor',
    version: 'test',
    chat: vi.fn(async (_messages: TUniversalMessage[], options?: IChatOptions) => {
      options?.onSettlement?.({
        usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
        cost: { status: 'billed', amountMicroUsd },
      });
      return {
        id: 'answer',
        role: 'assistant' as const,
        content: 'done',
        state: 'complete' as const,
        timestamp: new Date(),
      };
    }),
    modelLimits: () => ({ contextWindow: 200_000 }),
    generateResponse: async () => ({ content: '' }),
    supportsTools: () => false,
    validateConfig: () => true,
  } as unknown as IAIProvider;
}

function deps(provider: IAIProvider): IInProcessSubagentRunnerDeps {
  return {
    host: createTestFrameworkHost(),
    config: { provider: {}, permissions: { allow: [], deny: [] } },
    model: 'child-model',
    context: { agentsMd: '', projectNotesMd: '' },
    tools: [],
    terminal: { write: vi.fn(), writeError: vi.fn() },
    provider,
    permissionMode: 'bypassPermissions',
    customAgentRegistry: () => DEFINITION,
  } as unknown as IInProcessSubagentRunnerDeps;
}

const job = {
  taskId: 'task_1',
  request: {
    agentType: 'worker',
    prompt: 'Do work',
    parentSessionId: 'parent',
    depth: 1,
    cwd: process.cwd(),
    permissionPolicy: 'inherit-allowlist',
  },
} as ISubagentJobStart;

describe('an in-process child run reports its spend', () => {
  it('folds the calls its session settled by the model that answered, billed as stated', async () => {
    const result = await createInProcessSubagentRunner(deps(providerBilling(700))).start(job)
      .result;

    expect(result.spendByModel).toEqual([
      expect.objectContaining({
        providerId: 'vendor',
        modelId: 'child-model',
        calls: 1,
        promptTokens: 100,
        completionTokens: 20,
        cost: { status: 'billed', amountMicroUsd: 700 },
      }),
    ]);
    const entry = createChildRunUsageEntry(result, { scope: 'subagent', id: 'task_1' });
    expect(entry.data?.usage?.cost).toEqual({ status: 'billed', amountMicroUsd: 700 });
    expect(entry.data?.modelShares).toEqual([
      expect.objectContaining({
        modelId: 'child-model',
        cost: { status: 'billed', amountMicroUsd: 700 },
      }),
    ]);
  });
});

describe('a child run observation', () => {
  const calls = [
    invokedCall({
      callId: 'a',
      modelId: 'small',
      usage: { provenance: 'complete', promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      cost: { status: 'billed', amountMicroUsd: 300 },
    }),
    invokedCall({
      callId: 'b',
      modelId: 'small',
      usage: { provenance: 'complete', promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      cost: { status: 'billed', amountMicroUsd: 200 },
    }),
    invokedCall({
      callId: 'c',
      modelId: 'large',
      usage: { provenance: 'complete', promptTokens: 40, completionTokens: 10, totalTokens: 50 },
      cost: { status: 'unknown', reason: 'no-rate' },
    }),
  ];

  it('carries a share per model and a cost that counts the unpriced call, not one unpriced run', () => {
    const collector = createChildSpendCollector();
    calls.forEach(collector.observe);
    const entry = createChildRunUsageEntry(
      { spendByModel: collector.spendByModel() },
      { scope: 'background', id: 'task_2' },
    );

    expect(entry.data?.modelShares?.map((share) => [share.modelId, share.cost])).toEqual([
      ['small', { status: 'billed', amountMicroUsd: 500 }],
      ['large', { status: 'unknown', unpriced: 1 }],
    ]);
    expect(entry.data?.usage).toMatchObject({
      totalTokens: 80,
      cost: { status: 'billed', amountMicroUsd: 500, unpriced: 1 },
    });
  });

  it('states tokens only, as one unpriced part, when the run reported no spend', () => {
    const entry = createChildRunUsageEntry(
      { usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } },
      { scope: 'subagent', id: 'agent_1' },
    );
    expect(entry.data?.modelShares).toBeUndefined();
    expect(entry.data?.usage).toMatchObject({
      totalTokens: 150,
      cost: { status: 'unknown', unpriced: 1 },
    });
  });

  it('reports no spend when no call named a model', () => {
    const collector = createChildSpendCollector();
    collector.observe(invokedCall({ callId: 'x' }));
    expect(collector.spendByModel()).toBeUndefined();
  });

  it('reports no spend when one call that cost something names no model', () => {
    const collector = createChildSpendCollector();
    calls.forEach(collector.observe);
    collector.observe(
      invokedCall({
        callId: 'side',
        usage: { provenance: 'complete', promptTokens: 5, completionTokens: 1, totalTokens: 6 },
        cost: { status: 'billed', amountMicroUsd: 90 },
      }),
    );
    expect(collector.spendByModel()).toBeUndefined();
  });

  it('labels the tokens estimated when a call left its usage incomplete', () => {
    const collector = createChildSpendCollector();
    calls.forEach(collector.observe);
    collector.observe(
      invokedCall({
        callId: 'd',
        modelId: 'small',
        usage: { provenance: 'partial', promptTokens: 7 },
        cost: { status: 'unknown', reason: 'usage-incomplete' },
      }),
    );
    const entry = createChildRunUsageEntry(
      { spendByModel: collector.spendByModel() },
      { scope: 'subagent', id: 'agent_2' },
    );
    expect(entry.data?.usage).toMatchObject({ kind: 'estimated', totalTokens: 80 });
  });

  it('labels the tokens exact when every call stated complete usage', () => {
    const collector = createChildSpendCollector();
    calls.forEach(collector.observe);
    const entry = createChildRunUsageEntry(
      { spendByModel: collector.spendByModel() },
      { scope: 'subagent', id: 'agent_3' },
    );
    expect(entry.data?.usage?.kind).toBe('exact');
  });
});
