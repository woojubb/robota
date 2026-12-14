/**
 * A round plans against the window the host states, else the one its provider declares for the run,
 * and against nothing when neither speaks. The pre-send stop, the tool-result budget, the checkpoint
 * and the tool-search share all read that one answer.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { ConversationAgent } from '../../core/conversation-agent';
import { AbstractTool } from '../../abstracts/abstract-tool';
import { TOOL_SEARCH_TOOL_NAME } from '../../interfaces/tool-search';
import { FunctionTool } from '../../tool-registry';
import { createScriptedProvider } from '../../testing/scripted-provider';

import type { IAgentConfig } from '../../interfaces/agent';
import type { TExecutionJournalRecord } from '../../interfaces/execution-journal';
import type { IModelLimits } from '../../interfaces/model-facts';
import type { IToolResult, TToolParameters } from '../../interfaces/tool';
import type { IToolSchema } from '../../interfaces/tool-schema';

/** 1 200 000 characters estimate to roughly 300 000 tokens. */
const THREE_HUNDRED_THOUSAND_TOKENS = 'x'.repeat(1_200_000);
/** A model name no registry has ever heard of. */
const UNREGISTERED_MODEL = 'unregistered-gateway/model-9';

const agents: ConversationAgent[] = [];
afterEach(async () => {
  await Promise.all(agents.splice(0).map((agent) => agent.destroy()));
});

type TModelLimitsReader = (model: string, executionId?: string) => IModelLimits | undefined;

function build(
  modelLimits: TModelLimitsReader | undefined,
  config: Partial<IAgentConfig> = {},
  turns: Parameters<typeof createScriptedProvider>[0] = [{ text: 'answered' }],
) {
  const scripted = createScriptedProvider(turns);
  if (modelLimits) scripted.provider.modelLimits = modelLimits;
  const agent = new ConversationAgent({
    name: 'window-planning',
    aiProviders: [scripted.provider],
    defaultModel: { provider: scripted.provider.name, model: UNREGISTERED_MODEL },
    logging: { level: 'silent', enabled: false },
    ...config,
  } as IAgentConfig);
  agents.push(agent);
  return { agent, ...scripted };
}

describe('the pre-send stop', () => {
  it('is measured against the window the provider declares, not a default', async () => {
    const f = build(() => ({ contextWindow: 1_000_000 }));
    await f.agent.run(THREE_HUNDRED_THOUSAND_TOKENS);
    expect(f.requests).toHaveLength(1);
  });

  it('stops a run that does not fit the declared window', async () => {
    const f = build(() => ({ contextWindow: 310_000 }));
    await f.agent.run(THREE_HUNDRED_THOUSAND_TOKENS);
    expect(f.requests).toHaveLength(0);
    expect(f.agent.getHistory().at(-1)?.content).toContain('Context window is near capacity');
  });

  it('is never applied for a provider that declares nothing', async () => {
    const f = build(undefined);
    await f.agent.run(THREE_HUNDRED_THOUSAND_TOKENS);
    expect(f.requests).toHaveLength(1);
    const silent = build(() => undefined);
    await silent.agent.run(THREE_HUNDRED_THOUSAND_TOKENS);
    expect(silent.requests).toHaveLength(1);
  });

  it('is bounded by a configured contextMaxTokens over a larger declared window', async () => {
    const f = build(() => ({ contextWindow: 1_000_000 }), { contextMaxTokens: 100_000 });
    await f.agent.run(THREE_HUNDRED_THOUSAND_TOKENS);
    expect(f.requests).toHaveLength(0);
  });

  it('is bounded by a configured contextMaxTokens on a silent provider', async () => {
    const f = build(undefined, { contextMaxTokens: 100_000 });
    await f.agent.run(THREE_HUNDRED_THOUSAND_TOKENS);
    expect(f.requests).toHaveLength(0);
  });

  it("asks a routing provider with the run's identity", async () => {
    const asked: Array<{ model: string; executionId: string | undefined }> = [];
    // Only the run that moved is bound to the small route; a question with no run describes the primary.
    const f = build((model, executionId) => {
      asked.push({ model, executionId });
      return { contextWindow: executionId === undefined ? 1_000_000 : 50_000 };
    });
    const executionIds = new Set<string>();
    await f.agent.run(THREE_HUNDRED_THOUSAND_TOKENS, {
      onExecutionEvent: (_event, data) => {
        const id = (data as { executionId?: unknown }).executionId;
        if (typeof id === 'string') executionIds.add(id);
      },
    });
    expect(f.requests).toHaveLength(0);
    const withRun = asked.filter((question) => question.executionId !== undefined);
    expect(withRun.length).toBeGreaterThan(0);
    for (const question of withRun) {
      expect(question.model).toBe(UNREGISTERED_MODEL);
      expect(executionIds.has(question.executionId!)).toBe(true);
    }
  });
});

describe('the checkpoint', () => {
  async function journaledRun(modelLimits: TModelLimitsReader | undefined) {
    const scripted = build(
      modelLimits,
      {
        tools: [
          new FunctionTool(
            {
              name: 'act',
              description: 'Test action',
              parameters: { type: 'object', properties: {} },
            },
            async () => 'acted',
          ),
        ],
      },
      [{ toolCalls: [{ name: 'act', args: {} }] }, { text: 'done' }],
    );
    const records: TExecutionJournalRecord[] = [];
    await expect(
      scripted.agent.run('go', {
        executionJournal: {
          append: async (record) => {
            records.push(structuredClone(record));
            if (record.kind === 'model-response') throw new Error('stop after the response');
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'EXECUTION_JOURNAL_FAILED' });
    const response = records.find((record) => record.kind === 'model-response');
    const request = records.find((record) => record.kind === 'model-request');
    if (response?.kind !== 'model-response' || request?.kind !== 'model-request')
      throw new Error('Missing journal records');
    return { records, request, response };
  }

  it('records the window the round planned with', async () => {
    const { request } = await journaledRun(() => ({ contextWindow: 123_456 }));
    expect(request.checkpoint?.contextLimit).toBe(123_456);
  });

  it('carries no contextLimit when nothing states a window, and execution resumes from it', async () => {
    const { records, request, response } = await journaledRun(undefined);
    expect(request.checkpoint).toBeDefined();
    expect(request.checkpoint).not.toHaveProperty('contextLimit');
    const fresh = build(undefined, {
      tools: [
        new FunctionTool(
          {
            name: 'act',
            description: 'Test action',
            parameters: { type: 'object', properties: {} },
          },
          async () => 'acted',
        ),
      ],
    });
    await fresh.agent.resumeToolCalls({
      executionId: response.executionId,
      callId: response.callId,
      journal: {
        read: async () => structuredClone(records),
        append: async () => {},
      },
    });
    expect(fresh.requests).toHaveLength(0);
    expect(fresh.agent.getHistory().map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
    ]);
  });
});

describe('tool-search deferral share', () => {
  class SchemaTool extends AbstractTool {
    constructor(override readonly schema: IToolSchema) {
      super();
    }
    protected override async executeImpl(_parameters: TToolParameters): Promise<IToolResult> {
      return { success: true, data: {} };
    }
  }
  const heavy = (name: string): IToolSchema => ({
    name,
    description: 'd'.repeat(700),
    parameters: { type: 'object', properties: {} },
    deferLoading: true,
  });
  const loader: IToolSchema = {
    name: TOOL_SEARCH_TOOL_NAME,
    description: 'loads deferred tools',
    parameters: { type: 'object', properties: {} },
  };
  async function offeredNames(modelLimits: TModelLimitsReader | undefined): Promise<string[]> {
    const f = build(modelLimits, {
      toolSearch: 'auto',
      tools: [loader, heavy('a'), heavy('b'), heavy('c')].map((schema) => new SchemaTool(schema)),
    });
    await f.agent.run('hello');
    return (f.chatOptions[0]?.tools ?? []).map((tool) => tool.name);
  }

  it('defers when the declared window is small enough for the share to be reached', async () => {
    expect(await offeredNames(() => ({ contextWindow: 4_000 }))).not.toContain('a');
  });

  it('is left to the count rule alone when the provider declares nothing', async () => {
    expect(await offeredNames(undefined)).toContain('a');
  });
});
