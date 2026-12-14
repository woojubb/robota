import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdvisorController, createAdvisorTool } from '@robota-sdk/agent-framework';
import { scriptedSession, type ScriptedSessionHarness } from '@robota-sdk/agent-framework/testing';

import { createSessionCommandModule } from '../session/session-command-module.js';

import type { IAIProvider, IChatOptions } from '@robota-sdk/agent-core';

const ADVISOR_MODEL = 'advisor-model';
const MAIN_MODEL = 'main-model';
// 3_000 prompt and 400 completion tokens at 5 and 25 USD per million.
const ADVISOR_COST_MICRO_USD = 25_000;
// 1_000 + 100 and 1_200 + 50 tokens at 1 and 5 USD per million.
const MAIN_COST_MICRO_USD = [1_500, 1_450];

function advisorProvider(): IAIProvider {
  return {
    name: 'advisor-vendor',
    version: 'test',
    modelLimits: () => ({ contextWindow: 200_000 }),
    chat: vi.fn(async (_messages: unknown, options?: IChatOptions) => {
      options?.onSettlement?.({
        usage: { promptTokens: 3_000, completionTokens: 400, totalTokens: 3_400 },
        cost: { status: 'estimated', amountMicroUsd: ADVISOR_COST_MICRO_USD },
      });
      return {
        id: 'advice',
        role: 'assistant' as const,
        content: 'Run the tests before declaring done.',
        state: 'complete' as const,
        timestamp: new Date(),
      };
    }),
  } as unknown as IAIProvider;
}

describe('advisor usage in a real session', () => {
  let harness: ScriptedSessionHarness | undefined;

  afterEach(async () => {
    await harness?.dispose();
    harness = undefined;
  });

  it('/cost totals the turn and the advisor call, with the cost the advisor stated, and both persist', async () => {
    const controller = new AdvisorController({
      spec: { profile: 'strong' },
      resolveTarget: () => ({
        provider: advisorProvider(),
        model: ADVISOR_MODEL,
        destination: 'advisor-vendor@api.test',
      }),
      consent: { has: () => true, grant: () => undefined },
    });
    harness = scriptedSession({
      turns: [
        {
          toolCalls: [{ name: 'Advisor', args: { question: 'done?' } }],
          usage: {
            inputTokens: 1_000,
            outputTokens: 100,
            provenance: 'complete',
            cost: { status: 'estimated', amountMicroUsd: MAIN_COST_MICRO_USD[0]! },
          },
        },
        {
          text: 'All done.',
          usage: {
            inputTokens: 1_200,
            outputTokens: 50,
            provenance: 'complete',
            cost: { status: 'estimated', amountMicroUsd: MAIN_COST_MICRO_USD[1]! },
          },
        },
      ],
      model: MAIN_MODEL,
      persistence: true,
      additionalTools: [createAdvisorTool(controller)],
      commandModules: [createSessionCommandModule()],
    });

    await harness.submit('finish the task');
    const result = await harness.command('cost');
    const data = result?.data as Record<string, number | string[] | undefined>;

    const persisted = harness.sessionRecord()?.history ?? [];
    const summaries = persisted
      .filter((entry) => entry.type === 'usage-observation')
      .map(
        (entry) =>
          entry.data as {
            usage?: { promptTokens: number; completionTokens: number };
            source?: { scope: string };
          },
      )
      .filter((observation) => observation.usage !== undefined);
    const turn = summaries.find((summary) => summary.source?.scope === 'main')?.usage;
    expect(turn).toBeDefined();
    expect(summaries).toHaveLength(2);
    expect(data.inputTokens).toBe(turn!.promptTokens + 3_000);
    expect(data.outputTokens).toBe(turn!.completionTokens + 400);
    expect(data.cost).toMatchObject({
      status: 'estimated',
      amountMicroUsd: ADVISOR_COST_MICRO_USD + MAIN_COST_MICRO_USD[0]! + MAIN_COST_MICRO_USD[1]!,
    });
    expect(result?.message).toContain(`Advisor (${ADVISOR_MODEL})`);
    expect(result?.message).toContain('By source:');

    const advisorObservation = persisted.find(
      (entry) =>
        entry.type === 'usage-observation' &&
        (entry.data as { modelId?: string }).modelId === ADVISOR_MODEL,
    );
    expect(advisorObservation?.data).toMatchObject({
      providerId: 'advisor-vendor',
      usage: {
        promptTokens: 3_000,
        completionTokens: 400,
        cost: { status: 'estimated', amountMicroUsd: ADVISOR_COST_MICRO_USD },
      },
    });
  });
});
