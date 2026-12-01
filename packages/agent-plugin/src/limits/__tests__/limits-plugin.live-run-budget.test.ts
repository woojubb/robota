import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AbstractPlugin,
  attestProviderBilledCost,
  attestProviderEstimatedCost,
  clearRegisteredModelPrices,
  ConversationAgent,
  FunctionTool,
  PluginError,
  registerModelPrices,
} from '@robota-sdk/agent-core';
import { createScriptedProvider, type TScriptedTurn } from '@robota-sdk/agent-core/testing';

import { LimitsPlugin, type ILimitsPluginOptions } from '../limits-plugin';

import type {
  IPluginExecutionContext,
  IToolExecutionContext,
  TExecutionJournalRecord,
  TPluginProviderCallCost,
  TToolEffectAdmission,
  TToolParameters,
} from '@robota-sdk/agent-core';

const model = 'observed-budget-model';
const usage = { inputTokens: 2_000, outputTokens: 500, provenance: 'complete' as const };
const turns = [
  { toolCalls: [{ name: 'ping', args: {} }], usage },
  { text: 'First answer', usage },
  { text: 'Unpriced answer', usage },
  { text: 'Free answer', usage },
] as const;

function setup(
  script: readonly TScriptedTurn[] = turns,
  limitsOptions: Partial<ILimitsPluginOptions> = {},
  {
    charges = [undefined, 0.0025, null, 0],
    estimates = [],
  }: {
    charges?: readonly (number | null | undefined)[];
    estimates?: readonly (number | null | undefined)[];
  } = {},
) {
  registerModelPrices({
    id: model,
    inputPerMillion: 2.5,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.25,
    cacheWritePerMillion: 3,
  });
  const fixture = createScriptedProvider(script);
  const originalChat = fixture.provider.chat.bind(fixture.provider);
  const chat = vi.fn<typeof originalChat>(async (messages, options) => {
    const reply = await originalChat(messages, options);
    const index = fixture.requests.length - 1;
    if (index === 0) {
      reply.metadata = { ...reply.metadata, cacheReadTokens: 1_000, cacheWriteTokens: 500 };
    }
    attestProviderEstimatedCost(reply, estimates[index]);
    return attestProviderBilledCost(reply, charges[index]);
  });
  fixture.provider.chat = chat;
  const observed = vi.fn();
  class AdvisoryHooks extends AbstractPlugin {
    name = 'advisory-fixture';
    version = 'fixture';

    override async checkExecutionAdmission(): Promise<void> {
      throw new Error('Fixture admission hook fault');
    }

    override async beforeExecution(): Promise<void> {
      throw new Error('Fixture lifecycle hook fault');
    }

    override async afterProviderCallCost(context: IPluginExecutionContext, cost: TPluginProviderCallCost) {
      observed(context.sessionId, cost);
    }
  }
  const limits = new LimitsPlugin({ strategy: 'none', maxRunCost: 0.01, ...limitsOptions });
  const ping = new FunctionTool(
    { name: 'ping', description: 'Return a fixture response.', parameters: { type: 'object', properties: {} } },
    async () => 'pong',
  );
  const agent = new ConversationAgent({
    name: 'budget-fixture',
    conversationId: 'budget-conversation',
    aiProviders: [fixture.provider],
    defaultModel: { provider: fixture.provider.name, model },
    tools: [ping],
    plugins: [new AdvisoryHooks(), limits],
    logging: { level: 'silent', enabled: false },
  });
  return { agent, limits, chat, observed, ping };
}

afterEach(() => clearRegisteredModelPrices());

describe('observed run budget through ConversationAgent', () => {
  it('accrues tool and summary requests, then refuses the next turn before it reaches history or the provider', async () => {
    const { agent, limits, chat, observed } = setup();
    try {
      await expect(agent.run('First turn', { maxExecutionRounds: 1 })).resolves.toBe('First answer');
      const estimated = (500 * 2.5 + 1_000 * 0.25 + 500 * 3 + 500 * 10) / 1_000_000;
      expect(observed.mock.calls).toEqual([
        ['budget-conversation', { status: 'estimated', costUsd: estimated }],
        ['budget-conversation', { status: 'billed', costUsd: 0.0025 }],
      ]);
      expect(limits.getRunCost('budget-conversation')).toBeCloseTo(estimated + 0.0025);

      const history = agent.getHistory();
      await expect(agent.run('Refused turn')).rejects.toBeInstanceOf(PluginError);
      expect(agent.getHistory()).toEqual(history);
      expect(chat).toHaveBeenCalledTimes(2);
    } finally {
      await agent.destroy();
    }
  });

  it('uses route estimates from tool and forced-summary calls in the next-turn budget', async () => {
    const { agent, limits, chat, observed } = setup([...turns, { text: 'Budget reached', usage }], {}, {
      charges: [undefined, undefined, undefined, 0],
      estimates: [0.004, 0.005, null, 0.1, 0.002],
    });
    try {
      await expect(agent.run('Run a tool and summarize', { maxExecutionRounds: 1 })).resolves.toBe('First answer');
      await expect(agent.run('Unpriced operation')).resolves.toBe('Unpriced answer');
      await expect(agent.run('No charge')).resolves.toBe('Free answer');
      await expect(agent.run('Spend the remainder')).resolves.toBe('Budget reached');

      expect(observed.mock.calls).toEqual([
        ['budget-conversation', { status: 'estimated', costUsd: 0.004 }],
        ['budget-conversation', { status: 'estimated', costUsd: 0.005 }],
        ['budget-conversation', { status: 'unknown' }],
        ['budget-conversation', { status: 'billed', costUsd: 0 }],
        ['budget-conversation', { status: 'estimated', costUsd: 0.002 }],
      ]);
      expect(limits.getRunCost('budget-conversation')).toBeCloseTo(0.011);
      const history = agent.getHistory();
      await expect(agent.run('Refused turn')).rejects.toBeInstanceOf(PluginError);
      expect(agent.getHistory()).toEqual(history);
      expect(chat).toHaveBeenCalledTimes(5);
    } finally {
      await agent.destroy();
    }
  });

  it('allows new turns while the budget plugin is disabled', async () => {
    const { agent, limits, chat } = setup(turns, { enabled: false, maxRunCost: 0 });
    try {
      await expect(agent.run('Allowed while disabled', { maxExecutionRounds: 1 })).resolves.toBe('First answer');
      expect(limits.getRunCost('budget-conversation')).toBe(0);
      limits.enable();
      await expect(agent.run('Refused when enabled')).rejects.toBeInstanceOf(PluginError);
      expect(chat).toHaveBeenCalledTimes(2);
    } finally {
      await agent.destroy();
    }
  });

  it('retains priced calls when a later provider request fails', async () => {
    const { agent, limits, observed } = setup([turns[0]]);
    try {
      await expect(agent.run('Fail on the summary', { maxExecutionRounds: 1 })).rejects.toThrow('script exhausted');
      expect(limits.getRunCost('budget-conversation')).toBeCloseTo(0.008);
      expect(observed.mock.calls).toEqual([
        ['budget-conversation', { status: 'estimated', costUsd: 0.008 }],
        ['budget-conversation', { status: 'unknown' }],
      ]);
    } finally {
      await agent.destroy();
    }
  });

  it.each([
    { failedResponse: 1, abortDuringWrite: false, expectedCost: 0.008 },
    { failedResponse: 2, abortDuringWrite: true, expectedCost: 0.0105 },
  ])('retains model charges when response append $failedResponse fails', async ({
    failedResponse, abortDuringWrite, expectedCost,
  }) => {
    const { agent, limits, observed, chat } = setup();
    const abort = new AbortController();
    let responses = 0;
    try {
      await expect(agent.run('Journal write fails', {
        sessionId: 'journal-session',
        maxExecutionRounds: 1,
        signal: abort.signal,
        executionJournal: {
          append: async (record) => {
            if (record.kind !== 'model-response' || ++responses !== failedResponse) return;
            if (abortDuringWrite) abort.abort();
            throw new Error('Model response could not be stored');
          },
        },
      })).rejects.toMatchObject({
        code: 'EXECUTION_JOURNAL_FAILED',
        kind: 'model-response',
        cause: { message: 'Model response could not be stored' },
      });
      expect(chat).toHaveBeenCalledTimes(failedResponse);
      expect(limits.getRunCost('journal-session')).toBeCloseTo(expectedCost, 10);
      expect(observed.mock.calls).toEqual([
        ['journal-session', { status: 'estimated', costUsd: 0.008 }],
        ...(failedResponse === 2 ? [['journal-session', { status: 'billed', costUsd: 0.0025 }]] : []),
      ]);
    } finally {
      await agent.destroy();
    }
  });

  it.each([
    { originalSession: 'original-session', sessionId: undefined },
    { originalSession: 'original-session', sessionId: 'tool-context-session' },
    { originalSession: undefined, sessionId: 'tool-context-session' },
  ])(
    'charges the original budget for public resume $originalSession / $sessionId',
    async ({ originalSession, sessionId }) => {
      const budgetKey = originalSession ?? 'budget-conversation';
      const { agent, limits, observed, ping, chat } = setup();
      const records: TExecutionJournalRecord[] = [];
      const journal = {
        append: async (record: TExecutionJournalRecord) => { records.push(structuredClone(record)); },
        read: async () => structuredClone(records),
      };
      const effect = vi.fn();
      Object.assign(ping, {
        executeWithAdmission: async (
          parameters: TToolParameters,
          context: IToolExecutionContext,
          admit: TToolEffectAdmission,
        ) => {
          const answer = await context.continuation?.request({
            kind: 'fixture/approval',
            data: {},
          });
          if (answer?.approved !== true) return { success: false, error: 'Denied by host' };
          await admit(parameters);
          effect(context.sessionId);
          return ping.execute(parameters, context);
        },
      });

      try {
        await expect(agent.run('Suspend for approval', {
          sessionId: originalSession,
          executionJournal: journal,
          maxExecutionRounds: 1,
        })).rejects.toMatchObject({ code: 'EXECUTION_SUSPENDED' });
        expect(limits.getRunCost(budgetKey)).toBeCloseTo(0.008, 10);
        expect(effect).not.toHaveBeenCalled();

        const wait = records.find((record) => record.kind === 'tool-wait');
        if (!wait) throw new Error('Missing persisted approval request');
        await expect(agent.resume({
          executionId: wait.executionId,
          journal,
          ...(sessionId !== undefined && { sessionId }),
          toolResponses: [{
            requestId: wait.request.requestId,
            responseId: 'approved-reply',
            response: { approved: true },
          }],
        })).resolves.toBe('First answer');
        expect(effect).toHaveBeenCalledExactlyOnceWith(sessionId);
        expect(chat).toHaveBeenCalledTimes(2);
        expect(observed.mock.calls).toEqual([
          [budgetKey, { status: 'estimated', costUsd: 0.008 }],
          [budgetKey, { status: 'billed', costUsd: 0.0025 }],
        ]);
        expect(limits.getRunCost(budgetKey)).toBeCloseTo(0.0105, 10);
        if (originalSession) expect(limits.getRunCost('budget-conversation')).toBe(0);
        expect(limits.getRunCost('tool-context-session')).toBe(0);
        expect(records.findLast((record) => record.kind === 'model-request')).toMatchObject({
          checkpoint: { continuation: { options: { sessionId: budgetKey } } },
        });
        await expect(agent.run('Refused after resume', { sessionId: originalSession }))
          .rejects.toBeInstanceOf(PluginError);
        expect(chat).toHaveBeenCalledTimes(2);
      } finally {
        await agent.destroy();
      }
    },
  );

  it('keeps session identities separate and distinguishes zero from a reported unknown charge', async () => {
    const { agent, limits, observed } = setup();
    try {
      await agent.run('First turn', { maxExecutionRounds: 1, sessionId: 'session-a', userId: 'user' });
      expect(limits.getRunCost('session-a')).toBeGreaterThan(0.01);
      await expect(agent.run('Second session', { sessionId: 'session-b', userId: 'user' })).resolves.toBe('Unpriced answer');
      await expect(agent.run('Free turn', { sessionId: 'session-b', userId: 'user' })).resolves.toBe('Free answer');
      expect(limits.getRunCost('session-b')).toBe(0);
      expect(observed.mock.calls.slice(-2)).toEqual([
        ['session-b', { status: 'unknown' }],
        ['session-b', { status: 'billed', costUsd: 0 }],
      ]);
    } finally {
      await agent.destroy();
    }
  });
});
