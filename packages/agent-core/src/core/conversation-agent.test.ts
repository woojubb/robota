import { describe, it, expect, vi, afterEach } from 'vitest';
import { z } from 'zod';
import { ConversationAgent } from './conversation-agent';
import type { IAgentConfig, IRunOptions } from '../interfaces/agent';
import { AbstractAIProvider } from '../abstracts/abstract-ai-provider';
import { AbstractPlugin } from '../abstracts/abstract-plugin';
import { AbstractTool } from '../abstracts/abstract-tool';
import type { IToolSchema, IChatOptions } from '../interfaces/provider';
import type { IToolExecutionContext, IToolResult, TToolParameters } from '../interfaces/tool';
import type { TUniversalMessage } from '../interfaces/messages';
import { ConfigurationError, StructuredOutputError } from '../utils/errors';
import { isAbortFailure } from '../utils/abort-classification';

// Mock AI Provider that tracks calls
class TrackingProvider extends AbstractAIProvider {
  readonly name = 'tracking-provider';
  readonly version = '1.0.0';
  chatCalls: Array<{ messages: TUniversalMessage[]; options?: IChatOptions }> = [];

  constructor() {
    super();
  }

  async chat(messages: TUniversalMessage[], options?: IChatOptions): Promise<TUniversalMessage> {
    this.chatCalls.push({ messages, options });
    return {
      id: 'test-id',
      role: 'assistant',
      content: `Response to: ${messages[messages.length - 1]?.content ?? ''}`,
      state: 'complete' as const,
      timestamp: new Date(),
    };
  }

  override async *chatStream(
    messages: TUniversalMessage[],
    options?: IChatOptions,
  ): AsyncIterable<TUniversalMessage> {
    this.chatCalls.push({ messages, options });
    yield {
      id: 'test-id',
      role: 'assistant',
      content: 'Streamed chunk 1',
      state: 'complete' as const,
      timestamp: new Date(),
    };
    yield {
      id: 'test-id-2',
      role: 'assistant',
      content: 'Streamed chunk 2',
      state: 'complete' as const,
      timestamp: new Date(),
    };
  }
}

// A second provider with a different name
class SecondProvider extends AbstractAIProvider {
  readonly name = 'provider-2';
  readonly version = '1.0.0';

  async chat(messages: TUniversalMessage[]): Promise<TUniversalMessage> {
    return {
      id: 'test-id',
      role: 'assistant',
      content: `Provider-2: ${messages[messages.length - 1]?.content ?? ''}`,
      state: 'complete' as const,
      timestamp: new Date(),
    };
  }

  override async *chatStream(): AsyncIterable<TUniversalMessage> {
    yield {
      id: 'test-id',
      role: 'assistant',
      content: 'chunk',
      state: 'complete' as const,
      timestamp: new Date(),
    };
  }
}

// A provider whose stream ends with a usage-bearing chunk (stream_options.include_usage parity)
class UsageStreamProvider extends AbstractAIProvider {
  readonly name = 'usage-stream-provider';
  readonly version = '1.0.0';

  // A streaming provider emits its text through `options.onTextDelta` and STILL returns
  // the complete assembled message, and states its usage through the settlement port -- that is
  // what `IChatOptions.onTextDelta` requires. This double used to carry usage only on `chatStream`'s final chunk, which modelled the
  // second engine rather than the contract.
  async chat(_messages: TUniversalMessage[], options?: IChatOptions): Promise<TUniversalMessage> {
    options?.onTextDelta?.('streamed ');
    options?.onTextDelta?.('answer');
    options?.onSettlement?.({
      usage: { promptTokens: 123, completionTokens: 45, totalTokens: 168 },
      cost: { status: 'unknown', reason: 'no-rate' },
    });
    return {
      id: 'usage-1',
      role: 'assistant',
      content: 'streamed answer',
      state: 'complete' as const,
      timestamp: new Date(),
    };
  }
}

// Mock Tool with schema and execution tracking
class TrackingTool extends AbstractTool {
  executionCount = 0;

  override get schema(): IToolSchema {
    return {
      name: 'tracking-tool',
      description: 'A tool that tracks executions',
      parameters: {
        type: 'object' as const,
        properties: {
          query: { type: 'string' as const },
        },
      },
    };
  }

  protected override async executeImpl(
    parameters: TToolParameters,
    _context: IToolExecutionContext,
  ): Promise<IToolResult> {
    this.executionCount++;
    const query = typeof parameters.query === 'string' ? parameters.query : '';
    return {
      success: true,
      data: `Tool result for: ${query}`,
    };
  }
}

// A second tool with a different name
class AnotherTool extends AbstractTool {
  override get schema(): IToolSchema {
    return {
      name: 'another-tool',
      description: 'Another tool',
      parameters: { type: 'object' as const, properties: {} },
    };
  }

  protected override async executeImpl(): Promise<IToolResult> {
    return { success: true, data: 'ok' };
  }
}

// Plugin that records hook invocations
class RecordingPlugin extends AbstractPlugin {
  override readonly name = 'recording-plugin';
  override readonly version = '1.0.0';
  beforeRunCalls: string[] = [];
  afterRunCalls: Array<{ input: string; response: string }> = [];

  override async beforeRun(input: string, _options?: IRunOptions): Promise<void> {
    this.beforeRunCalls.push(input);
  }

  override async afterRun(input: string, response: string, _options?: IRunOptions): Promise<void> {
    this.afterRunCalls.push({ input, response });
  }
}

function createConfig(overrides: Partial<IAgentConfig> = {}): IAgentConfig {
  const provider = new TrackingProvider();
  return {
    name: 'Test Agent',
    aiProviders: [provider],
    defaultModel: {
      provider: 'tracking-provider',
      model: 'test-model',
      temperature: 0.5,
    },
    logging: { level: 'silent', enabled: false },
    ...overrides,
  };
}

/**
 * The whole run and disposal of an agent nothing holds back. A run on its way to the provider, or a
 * disposal, has fewer steps to take: started before this, it is there by the end unless it is held.
 */
async function anotherAgentRunsAndCloses(): Promise<void> {
  const agent = new ConversationAgent(createConfig());
  await agent.run('Elsewhere');
  await agent.destroy();
}

describe('ConversationAgent Core', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  // ----------------------------------------------------------------
  // System prompt handling
  // ----------------------------------------------------------------
  describe('system prompt', () => {
    it('should pass system message to provider via messages array', async () => {
      const provider = new TrackingProvider();
      const config = createConfig({
        aiProviders: [provider],
        systemMessage: 'You are a helpful assistant.',
      });

      const agent = new ConversationAgent(config);
      await agent.run('Hello');

      expect(provider.chatCalls).toHaveLength(1);
      const messages = provider.chatCalls[0].messages;
      const systemMsg = messages.find((m) => m.role === 'system');
      expect(systemMsg).toBeDefined();
      expect(systemMsg?.content).toBe('You are a helpful assistant.');
    });

    it('should work without a system message', async () => {
      const provider = new TrackingProvider();
      const config = createConfig({ aiProviders: [provider] });

      const agent = new ConversationAgent(config);
      const response = await agent.run('Hello');

      expect(response).toBe('Response to: Hello');
    });
  });

  // ----------------------------------------------------------------
  // Run execution flow
  // ----------------------------------------------------------------
  describe('run execution', () => {
    it('should return provider response from run', async () => {
      const agent = new ConversationAgent(createConfig());
      const response = await agent.run('What is 2+2?');

      expect(response).toBe('Response to: What is 2+2?');
    });

    it('should accumulate conversation history across runs', async () => {
      const agent = new ConversationAgent(createConfig());
      await agent.run('First message');
      await agent.run('Second message');

      const history = agent.getHistory();
      // 2 user messages + 2 assistant messages = 4
      expect(history.length).toBe(4);
    });

    it('should include previous messages when calling provider', async () => {
      const provider = new TrackingProvider();
      const config = createConfig({ aiProviders: [provider] });
      const agent = new ConversationAgent(config);

      await agent.run('First');
      await agent.run('Second');

      const secondCall = provider.chatCalls[1];
      const userMessages = secondCall.messages.filter((m) => m.role === 'user');
      expect(userMessages).toHaveLength(2);
      expect(userMessages[0].content).toBe('First');
      expect(userMessages[1].content).toBe('Second');
    });

    it('should emit replay-grade provider and history mutation events', async () => {
      const provider = new TrackingProvider();
      const config = createConfig({ aiProviders: [provider] });
      const agent = new ConversationAgent(config);
      const events: Array<{ event: string; data: Record<string, unknown> }> = [];

      await agent.run('Replay this', {
        onExecutionEvent: (event, data) => {
          events.push({ event, data });
        },
      });

      expect(events.map((entry) => entry.event)).toEqual(
        expect.arrayContaining([
          'provider_request',
          'provider_response_raw',
          'provider_response_normalized',
          'assistant_message_committed',
          'history_mutation',
        ]),
      );

      const rawEvent = events.find((entry) => entry.event === 'provider_response_raw');
      expect(rawEvent?.data).toEqual(
        expect.objectContaining({
          executionId: expect.any(String),
          round: 1,
          response: expect.objectContaining({ role: 'assistant' }),
        }),
      );

      const mutations = events.filter((entry) => entry.event === 'history_mutation');
      expect(mutations.map((entry) => entry.data)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            mutation: 'append_message',
            message: expect.objectContaining({ role: 'user', content: 'Replay this' }),
          }),
          expect.objectContaining({
            mutation: 'append_message',
            message: expect.objectContaining({ role: 'assistant' }),
          }),
        ]),
      );
    });

    it('should route provider-native raw payload callbacks into execution events', async () => {
      class NativePayloadProvider extends TrackingProvider {
        override async chat(
          messages: TUniversalMessage[],
          options?: IChatOptions,
        ): Promise<TUniversalMessage> {
          options?.onProviderNativeRawPayload?.({
            provider: this.name,
            apiSurface: 'test-surface',
            payloadKind: 'response',
            payload: { id: 'native-response-1', choices: [{ index: 0 }] },
          });
          return super.chat(messages, options);
        }
      }

      const provider = new NativePayloadProvider();
      const config = createConfig({ aiProviders: [provider] });
      const agent = new ConversationAgent(config);
      const events: Array<{ event: string; data: Record<string, unknown> }> = [];

      await agent.run('Native replay', {
        onExecutionEvent: (event, data) => {
          events.push({ event, data });
        },
      });

      const nativeEvent = events.find((entry) => entry.event === 'provider_native_raw_payload');
      expect(nativeEvent?.data).toEqual(
        expect.objectContaining({
          executionId: expect.any(String),
          round: 1,
          provider: 'tracking-provider',
          apiSurface: 'test-surface',
          payloadKind: 'response',
          sequence: 0,
          payload: { id: 'native-response-1', choices: [{ index: 0 }] },
        }),
      );
    });

    it('should emit provider stream raw delta events when provider text deltas arrive', async () => {
      class DeltaProvider extends TrackingProvider {
        override async chat(
          messages: TUniversalMessage[],
          options?: IChatOptions,
        ): Promise<TUniversalMessage> {
          options?.onTextDelta?.('alpha');
          options?.onTextDelta?.('beta');
          return super.chat(messages, options);
        }
      }

      const provider = new DeltaProvider();
      const config = createConfig({ aiProviders: [provider] });
      const agent = new ConversationAgent(config);
      const events: Array<{ event: string; data: Record<string, unknown> }> = [];

      await agent.run('Stream replay', {
        onTextDelta: vi.fn(),
        onExecutionEvent: (event, data) => {
          events.push({ event, data });
        },
      });

      const streamDeltas = events.filter((entry) => entry.event === 'provider_stream_raw_delta');
      expect(streamDeltas.map((entry) => entry.data.delta)).toEqual(['alpha', 'beta']);
      expect(streamDeltas.map((entry) => entry.data.sequence)).toEqual([0, 1]);
    });
  });

  // ----------------------------------------------------------------
  // Run concurrency contract
  // ----------------------------------------------------------------
  describe('run concurrency', () => {
    it('should serialize concurrent run() calls into strictly sequential history', async () => {
      class SlowProvider extends TrackingProvider {
        override async chat(
          messages: TUniversalMessage[],
          options?: IChatOptions,
        ): Promise<TUniversalMessage> {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return super.chat(messages, options);
        }
      }
      const provider = new SlowProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      const [first, second] = await Promise.all([
        agent.run('First concurrent'),
        agent.run('Second concurrent'),
      ]);

      expect(first).toBe('Response to: First concurrent');
      expect(second).toBe('Response to: Second concurrent');

      const history = agent.getHistory();
      expect(history.map((message) => ({ role: message.role, content: message.content }))).toEqual([
        { role: 'user', content: 'First concurrent' },
        { role: 'assistant', content: 'Response to: First concurrent' },
        { role: 'user', content: 'Second concurrent' },
        { role: 'assistant', content: 'Response to: Second concurrent' },
      ]);

      // The queued run must see the completed first exchange, not a partial one.
      const secondCall = provider.chatCalls[1];
      expect(
        secondCall.messages.some(
          (message) =>
            message.role === 'assistant' && message.content === 'Response to: First concurrent',
        ),
      ).toBe(true);
    });

    // Every public entry point goes through the same run slot, so each must fail the same way.
    const answerSchema = z.object({ answer: z.string() });
    const drain = async (stream: AsyncGenerator<string, unknown, undefined>): Promise<void> => {
      for await (const _chunk of stream) {
        // consume
      }
    };
    const entryPoints: Array<
      [string, (agent: ConversationAgent, signal: AbortSignal) => Promise<unknown>]
    > = [
      ['run()', (agent, signal) => agent.run('Aborted', { signal })],
      [
        'run() with structured output',
        (agent, signal) => agent.run('Aborted', { signal, output: answerSchema }),
      ],
      ['runStream()', (agent, signal) => drain(agent.runStream('Aborted', { signal }))],
      [
        'runStream() with structured output',
        (agent, signal) => drain(agent.runStream('Aborted', { signal, output: answerSchema })),
      ],
    ];
    const failureOf = (settling: Promise<unknown>): Promise<unknown> =>
      settling.then(
        () => {
          throw new Error('expected the run to reject');
        },
        (error: unknown) => error,
      );

    it.each(entryPoints)(
      '%s with an already-aborted signal and no other run fails as an abort before it started',
      async (_label, start) => {
        const provider = new TrackingProvider();
        const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));
        // A run that already FINISHED is not one this run waited behind.
        await agent.run('Earlier turn');
        const historyBefore = agent.getHistory();
        const callsBefore = provider.chatCalls.length;

        const controller = new AbortController();
        const reason = new Error('the user closed the panel');
        controller.abort(reason);
        const error = await failureOf(start(agent, controller.signal));

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).name).toBe('AbortError');
        expect((error as Error).message).toBe('Run aborted before it started');
        expect((error as Error).cause).toBe(reason);
        // Classified as an abort from the error alone, without the caller's signal.
        expect(isAbortFailure(error)).toBe(true);
        expect(provider.chatCalls).toHaveLength(callsBefore);
        expect(agent.getHistory()).toEqual(historyBefore);
        // The failed start released its slot: the next run proceeds.
        await expect(agent.run('After the abort')).resolves.toBe('Response to: After the abort');
      },
    );

    it("rethrows a pre-aborted signal's own abort reason as it is", async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));
      const controller = new AbortController();
      controller.abort();

      const error = await failureOf(agent.run('Aborted', { signal: controller.signal }));

      expect(error).toBe(controller.signal.reason);
      expect((error as Error).name).toBe('AbortError');
      expect(isAbortFailure(error)).toBe(true);
      expect(provider.chatCalls).toHaveLength(0);
      expect(agent.getHistory()).toEqual([]);
    });

    it('wraps a reason that only carries an abort in its cause, so the name still says abort', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));
      const parent = new AbortController();
      parent.abort();
      const reason = new Error('parent cancelled', { cause: parent.signal.reason });
      const controller = new AbortController();
      controller.abort(reason);

      const error = await failureOf(agent.run('Aborted', { signal: controller.signal }));

      // A name-only check (`error.name === 'AbortError'`) must see an abort, not the wrapper.
      expect((error as Error).name).toBe('AbortError');
      expect((error as Error).message).toBe('Run aborted before it started');
      expect((error as Error).cause).toBe(reason);
      expect(((error as Error).cause as Error).cause).toBe(parent.signal.reason);
      expect(provider.chatCalls).toHaveLength(0);
    });

    // The "queued" message depends on counting claimed slots; every way a run ends must give its
    // slot back, or a later lone run would be told it had been queued behind a run that is gone.
    const abortedRunMessage = async (agent: ConversationAgent): Promise<string> => {
      const controller = new AbortController();
      controller.abort('stop');
      const error = await failureOf(agent.run('Aborted', { signal: controller.signal }));
      return (error as Error).message;
    };

    it('gives the slot back after a run that failed', async () => {
      class FailingProvider extends TrackingProvider {
        override async chat(): Promise<TUniversalMessage> {
          throw new Error('provider exploded');
        }
      }
      const agent = new ConversationAgent(createConfig({ aiProviders: [new FailingProvider()] }));

      await expect(agent.run('Fails')).rejects.toThrow();

      expect(await abortedRunMessage(agent)).toBe('Run aborted before it started');
    });

    it('gives the slot back after a run that was itself aborted before it started', async () => {
      const agent = new ConversationAgent(createConfig());

      expect(await abortedRunMessage(agent)).toBe('Run aborted before it started');
      expect(await abortedRunMessage(agent)).toBe('Run aborted before it started');
    });

    it('gives the slot back after a runStream closed early by its consumer', async () => {
      const agent = new ConversationAgent(createConfig());
      const stream = agent.runStream('Closed early');
      await stream.next(); // the stream owns the slot now
      await stream.return('');

      expect(await abortedRunMessage(agent)).toBe('Run aborted before it started');
    });

    it.each(entryPoints)(
      '%s aborted while queued behind another run fails as an abort that says it was queued',
      async (_label, start) => {
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        class GatedProvider extends TrackingProvider {
          override async chat(
            messages: TUniversalMessage[],
            options?: IChatOptions,
          ): Promise<TUniversalMessage> {
            await firstGate;
            return super.chat(messages, options);
          }
        }
        const provider = new GatedProvider();
        const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

        const firstRun = agent.run('Holds the slot');
        const controller = new AbortController();
        const queuedFailure = failureOf(start(agent, controller.signal));

        controller.abort('superseded by a newer question');
        releaseFirst();

        await expect(firstRun).resolves.toBe('Response to: Holds the slot');
        const error = await queuedFailure;
        expect((error as Error).name).toBe('AbortError');
        expect((error as Error).message).toBe(
          'Run aborted while queued behind another run on this instance',
        );
        expect(isAbortFailure(error)).toBe(true);
        // The aborted run must never reach the provider or the history.
        expect(provider.chatCalls).toHaveLength(1);
        expect(agent.getHistory().map((message) => message.content)).toEqual([
          'Holds the slot',
          'Response to: Holds the slot',
        ]);
      },
    );

    it('should hold the run slot until runStream is fully consumed', async () => {
      const order: string[] = [];
      class RecordingProvider extends TrackingProvider {
        override async chat(
          messages: TUniversalMessage[],
          options?: IChatOptions,
        ): Promise<TUniversalMessage> {
          order.push(`provider asked: ${messages.at(-1)?.content}`);
          return super.chat(messages, options);
        }
      }
      const agent = new ConversationAgent(createConfig({ aiProviders: [new RecordingProvider()] }));

      const iterator = agent.runStream('Stream first')[Symbol.asyncIterator]();
      await iterator.next(); // stream is now mid-consumption and owns the slot

      const queuedRun = agent.run('Queued behind stream');
      await anotherAgentRunsAndCloses();

      // Drain the stream — completion releases the slot to the queued run.
      order.push('rest of the stream consumed');
      let next = await iterator.next();
      while (!next.done) {
        next = await iterator.next();
      }

      await expect(queuedRun).resolves.toBe('Response to: Queued behind stream');
      expect(order).toEqual([
        'provider asked: Stream first',
        'rest of the stream consumed',
        'provider asked: Queued behind stream',
      ]);
    });
  });

  // ----------------------------------------------------------------
  // Model option threading
  // ----------------------------------------------------------------
  describe('maxTokens/temperature threading', () => {
    it('run(): defaultModel.maxTokens reaches the provider request', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({
          aiProviders: [provider],
          defaultModel: {
            provider: 'tracking-provider',
            model: 'test-model',
            temperature: 0.5,
            maxTokens: 50,
          },
        }),
      );

      await agent.run('hello');

      expect(provider.chatCalls[0].options?.maxTokens).toBe(50);
      expect(provider.chatCalls[0].options?.temperature).toBe(0.5);
    });

    it('run(): per-run maxTokens/temperature override defaultModel', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      await agent.run('hello', { maxTokens: 25, temperature: 0.9 });

      expect(provider.chatCalls[0].options?.maxTokens).toBe(25);
      expect(provider.chatCalls[0].options?.temperature).toBe(0.9);
    });

    it('runStream(): defaultModel.maxTokens/temperature reach the provider request', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({
          aiProviders: [provider],
          defaultModel: {
            provider: 'tracking-provider',
            model: 'test-model',
            temperature: 0.5,
            maxTokens: 50,
          },
        }),
      );

      for await (const _chunk of agent.runStream('hello')) {
        // consume
      }

      expect(provider.chatCalls[0].options?.maxTokens).toBe(50);
      expect(provider.chatCalls[0].options?.temperature).toBe(0.5);
    });

    it('runStream(): per-run maxTokens/temperature override defaultModel', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      for await (const _chunk of agent.runStream('hello', {
        maxTokens: 25,
        temperature: 0.9,
      })) {
        // consume
      }

      expect(provider.chatCalls[0].options?.maxTokens).toBe(25);
      expect(provider.chatCalls[0].options?.temperature).toBe(0.9);
    });
  });

  // ----------------------------------------------------------------
  // Tool-choice threading
  // ----------------------------------------------------------------
  describe('toolChoice threading', () => {
    it('does not execute a provider tool call that contradicts toolChoice none', async () => {
      const tool = new TrackingTool();
      const provider = new TrackingProvider();
      provider.chat = async (_messages, options) => {
        provider.chatCalls.push({ messages: _messages, options });
        return {
          id: 'unexpected-tool',
          role: 'assistant',
          content: '',
          state: 'complete',
          timestamp: new Date(),
          toolCalls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'tracking-tool', arguments: '{"query":"private"}' },
            },
          ],
        };
      };
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider], tools: [tool] }));

      await expect(agent.run('external input', { toolChoice: 'none' })).rejects.toThrow(
        /toolChoice.*none/i,
      );
      expect(tool.executionCount).toBe(0);
      expect(provider.chatCalls[0]?.options?.tools).toBeUndefined();
    });

    it('run(): defaultModel.toolChoice reaches the provider request', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({
          aiProviders: [provider],
          tools: [new TrackingTool()],
          defaultModel: {
            provider: 'tracking-provider',
            model: 'test-model',
            toolChoice: 'none',
          },
        }),
      );

      await agent.run('hello');

      expect(provider.chatCalls[0].options?.toolChoice).toBe('none');
    });

    it('run(): per-run toolChoice overrides defaultModel', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({
          aiProviders: [provider],
          tools: [new TrackingTool()],
          defaultModel: {
            provider: 'tracking-provider',
            model: 'test-model',
            toolChoice: 'none',
          },
        }),
      );

      await agent.run('hello', { toolChoice: { tool: 'tracking-tool' } });

      expect(provider.chatCalls[0].options?.toolChoice).toEqual({ tool: 'tracking-tool' });
    });

    it('runStream(): defaultModel.toolChoice reaches the provider request', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({
          aiProviders: [provider],
          tools: [new TrackingTool()],
          defaultModel: {
            provider: 'tracking-provider',
            model: 'test-model',
            toolChoice: 'required',
          },
        }),
      );

      for await (const _chunk of agent.runStream('hello')) {
        // consume
      }

      expect(provider.chatCalls[0].options?.toolChoice).toBe('required');
    });

    it('runStream(): per-run toolChoice overrides defaultModel', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({
          aiProviders: [provider],
          tools: [new TrackingTool()],
          defaultModel: {
            provider: 'tracking-provider',
            model: 'test-model',
            toolChoice: 'required',
          },
        }),
      );

      for await (const _chunk of agent.runStream('hello', { toolChoice: 'none' })) {
        // consume
      }

      expect(provider.chatCalls[0].options?.toolChoice).toBe('none');
    });

    it('run(): a named toolChoice missing from the tool list throws (no silent ignore)', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [provider], tools: [new TrackingTool()] }),
      );

      await expect(agent.run('hello', { toolChoice: { tool: 'missing-tool' } })).rejects.toThrow(
        /missing-tool/,
      );
      expect(provider.chatCalls).toHaveLength(0);
    });

    it("run(): toolChoice 'required' with no tools throws", async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      await expect(agent.run('hello', { toolChoice: 'required' })).rejects.toThrow(
        /needs at least one tool/,
      );
      expect(provider.chatCalls).toHaveLength(0);
    });

    it('runStream(): a named toolChoice missing from the tool list throws', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [provider], tools: [new TrackingTool()] }),
      );

      await expect(async () => {
        for await (const _chunk of agent.runStream('hello', {
          toolChoice: { tool: 'missing-tool' },
        })) {
          // consume
        }
      }).rejects.toThrow(/missing-tool/);
      expect(provider.chatCalls).toHaveLength(0);
    });

    it("run(): a forced named tool applies to round 1 only — round 2 reverts to 'auto'", async () => {
      // Provider that requests the tool on the first call, then answers in prose.
      class ToolOnceProvider extends TrackingProvider {
        override async chat(
          messages: TUniversalMessage[],
          options?: IChatOptions,
        ): Promise<TUniversalMessage> {
          this.chatCalls.push({ messages, options });
          if (this.chatCalls.length === 1) {
            return {
              id: 'tool-call-round',
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call-1',
                  type: 'function',
                  function: { name: 'tracking-tool', arguments: '{"query":"q"}' },
                },
              ],
              state: 'complete' as const,
              timestamp: new Date(),
            };
          }
          return {
            id: 'final',
            role: 'assistant',
            content: 'done',
            state: 'complete' as const,
            timestamp: new Date(),
          };
        }
      }
      const provider = new ToolOnceProvider();
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [provider], tools: [new TrackingTool()] }),
      );

      await agent.run('hello', { toolChoice: { tool: 'tracking-tool' } });

      expect(provider.chatCalls.length).toBeGreaterThanOrEqual(2);
      expect(provider.chatCalls[0].options?.toolChoice).toEqual({ tool: 'tracking-tool' });
      expect(provider.chatCalls[1].options?.toolChoice).toBe('auto');
    });
  });

  // ----------------------------------------------------------------
  // ----------------------------------------------------------------
  // System prompt parity
  // ----------------------------------------------------------------
  //
  // Table-driven over BOTH entry points on purpose. `config.systemMessage` was the SEVENTH
  // capability the streaming path silently dropped -- the six before it are the pairs above
  // and their siblings, each caught after the fact and each patched by copying
  // one clause across. Asserting one entry point at a time is what let that repeat; a table fails
  // when the two diverge instead of when someone remembers to look.
  describe('system prompt parity', () => {
    const SYSTEM = 'You are PERSONA-ALPHA.';

    const drive = {
      async run(agent: ConversationAgent): Promise<void> {
        await agent.run('hello');
      },
      async runStream(agent: ConversationAgent): Promise<void> {
        for await (const _chunk of agent.runStream('hello')) {
          // consume
        }
      },
    };

    it.each([['run'], ['runStream']] as const)(
      '%s(): config.systemMessage reaches the provider as the system head',
      async (entryPoint) => {
        const provider = new TrackingProvider();
        const agent = new ConversationAgent(
          createConfig({ aiProviders: [provider], systemMessage: SYSTEM }),
        );

        await drive[entryPoint](agent);

        const sent = provider.chatCalls[0]?.messages ?? [];
        const systemMessages = sent.filter((m) => m.role === 'system');
        expect(systemMessages).toHaveLength(1);
        expect(systemMessages[0]?.content).toBe(SYSTEM);
        expect(sent[0]?.role).toBe('system');
      },
    );

    it.each([['run'], ['runStream']] as const)(
      '%s(): a second turn does not add a second system head',
      async (entryPoint) => {
        const provider = new TrackingProvider();
        const agent = new ConversationAgent(
          createConfig({ aiProviders: [provider], systemMessage: SYSTEM }),
        );

        await drive[entryPoint](agent);
        await drive[entryPoint](agent);

        // SPEC § System Prompt: exactly one, at the head -- injected once, then the log is reused.
        const second = provider.chatCalls[1]?.messages ?? [];
        expect(second.filter((m) => m.role === 'system')).toHaveLength(1);
        expect(agent.getHistory().filter((m) => m.role === 'system')).toHaveLength(1);
      },
    );

    it('a run() after a runStream() does not add a second system head', async () => {
      // The mixed case is the one the defect was reported from: the streaming turn
      // carried no system message and the first run() injected one MID-CONVERSATION.
      //
      // The assertion is on the STREAMING turn's own request. Asserting only the later run() or the
      // final getHistory() is accidental-green: `setSystemPrompt` normalizes to exactly one head
      // unconditionally, so both counts read 1 on the buggy code too. Measured -- an earlier
      // version of this case passed pre-fix.
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [provider], systemMessage: SYSTEM }),
      );

      await drive.runStream(agent);
      await drive.run(agent);

      const streamed = provider.chatCalls[0]?.messages ?? [];
      expect(streamed.filter((m) => m.role === 'system')).toHaveLength(1);
      expect(streamed[0]?.role).toBe('system');
      expect(provider.chatCalls[1]?.messages.filter((m) => m.role === 'system')).toHaveLength(1);
      expect(agent.getHistory().filter((m) => m.role === 'system')).toHaveLength(1);
    });

    it('runStream(): an ephemeral block joins the system head without being stored', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [provider], systemMessage: SYSTEM }),
      );

      for await (const _chunk of agent.runStream('hello', {
        ephemeralSystemContext: 'RECALLED-BLOCK',
      })) {
        // consume
      }

      const sent = provider.chatCalls[0]?.messages ?? [];
      expect(sent[0]?.content).toBe(SYSTEM);
      expect(sent.some((m) => m.role === 'system' && m.content === 'RECALLED-BLOCK')).toBe(true);
      // The ephemeral block is appended to the DERIVED array only.
      expect(agent.getHistory().some((m) => m.content === 'RECALLED-BLOCK')).toBe(false);
    });

    it('runStream(): updateSystemPrompt still wins over config.systemMessage', async () => {
      // The regression this fix risks: initializeConversationStore runs setSystemPrompt, so a
      // mis-ordered implementation could revert a live-updated head or append a second one.
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [provider], systemMessage: 'ALPHA' }),
      );

      agent.updateSystemPrompt('BETA');
      await drive.runStream(agent);

      const sent = provider.chatCalls[0]?.messages ?? [];
      expect(sent.filter((m) => m.role === 'system')).toHaveLength(1);
      expect(sent[0]?.content).toBe('BETA');
    });
  });

  // ----------------------------------------------------------------
  // Cancellation contract
  // ----------------------------------------------------------------
  describe('cancellation contract', () => {
    it('runStream(): aborting the run signal aborts the in-flight provider call', async () => {
      // This used to assert that the provider received the caller's signal OBJECT. That
      // identity held only because the deleted streaming engine called the provider directly and so
      // skipped `callProviderWithIdleTimeout`, which hands the provider a linked controller of its
      // own (execution-round-provider.ts:132) and detaches it once the call settles. Identity was a
      // property of the second engine, not of the cancellation contract -- and asserting it would
      // forbid the round path. What must hold, and what a caller actually depends on, is that an
      // abort reaches the provider while the call is still in flight.
      let started: () => void = () => {};
      const inFlight = new Promise<void>((resolve) => {
        started = resolve;
      });

      class BlockingProvider extends AbstractAIProvider {
        // `createConfig` names its default provider, so the double must answer to that name.
        readonly name = 'tracking-provider';
        readonly version = '1.0.0';
        sawAbort = false;

        async chat(
          _messages: TUniversalMessage[],
          options?: IChatOptions,
        ): Promise<TUniversalMessage> {
          expect(options?.signal).toBeDefined();
          return new Promise<TUniversalMessage>((_resolve, reject) => {
            options?.signal?.addEventListener(
              'abort',
              () => {
                this.sawAbort = true;
                reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
              },
              { once: true },
            );
            started();
          });
        }
      }

      const provider = new BlockingProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));
      const controller = new AbortController();

      const consumed = (async (): Promise<void> => {
        for await (const _chunk of agent.runStream('hello', { signal: controller.signal })) {
          // consume
        }
      })();

      await inFlight;
      controller.abort();

      // The turn then ends the way an aborted `run()` ends -- resolved and interrupted, not
      // rejected (the failure contract) -- so what this pins is the abort reaching the
      // provider. Were the signal not linked, the provider would never settle and this awaits
      // until the test times out; there is no way for it to pass without the propagation.
      await consumed;
      expect(provider.sawAbort).toBe(true);
    });

    it('run(): the run signal reaches IToolExecutionContext of executed tools', async () => {
      // Provider requests the tool once, then finishes — capture the tool context.
      let capturedSignal: AbortSignal | undefined;
      class SignalProbeTool extends AbstractTool {
        override get schema(): IToolSchema {
          return {
            name: 'signal-probe',
            description: 'captures the execution-context signal',
            parameters: { type: 'object' as const, properties: {} },
          };
        }
        protected override async executeImpl(
          _parameters: TToolParameters,
          context: IToolExecutionContext,
        ): Promise<IToolResult> {
          capturedSignal = context.signal;
          return { success: true, data: 'ok' };
        }
      }
      class ToolOnceProvider extends TrackingProvider {
        override async chat(
          messages: TUniversalMessage[],
          options?: IChatOptions,
        ): Promise<TUniversalMessage> {
          this.chatCalls.push({ messages, options });
          if (this.chatCalls.length === 1) {
            return {
              id: 'tc',
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call-1',
                  type: 'function',
                  function: { name: 'signal-probe', arguments: '{}' },
                },
              ],
              state: 'complete' as const,
              timestamp: new Date(),
            };
          }
          return {
            id: 'final',
            role: 'assistant',
            content: 'done',
            state: 'complete' as const,
            timestamp: new Date(),
          };
        }
      }
      const provider = new ToolOnceProvider();
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [provider], tools: [new SignalProbeTool()] }),
      );
      const controller = new AbortController();

      await agent.run('hello', { signal: controller.signal });

      expect(capturedSignal?.aborted).toBe(false);
      controller.abort();
      expect(capturedSignal?.aborted).toBe(true);
    });
  });

  describe('failed execution contract', () => {
    // Failures that escape the round-level provider catch (e.g. a malformed provider
    // response failing response validation) must reach run() callers as a rejection,
    // never as a normal-looking "Error: ..." response string.
    class MalformedResponseProvider extends TrackingProvider {
      override async chat(): Promise<TUniversalMessage> {
        return {
          id: 'bad',
          role: 'assistant',
          content: null as unknown as string,
          state: 'complete' as const,
          timestamp: new Date(),
        };
      }
      override async *chatStream(): AsyncIterable<TUniversalMessage> {
        yield {
          id: 'bad',
          role: 'assistant',
          content: null as unknown as string,
          state: 'complete' as const,
          timestamp: new Date(),
        };
      }
    }

    it('run() rejects on execution failure — never resolves with an "Error: ..." response string', async () => {
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [new MalformedResponseProvider()] }),
      );

      await expect(agent.run('hello')).rejects.toThrow(
        '[EXECUTION] Provider response must have content or tool calls',
      );
    });

    it('run() throws provider stream failures too (parity via provider-error structuring)', async () => {
      class ThrowingChatProvider extends TrackingProvider {
        override async chat(): Promise<TUniversalMessage> {
          throw new Error('provider exploded');
        }
        override async *chatStream(): AsyncIterable<TUniversalMessage> {
          yield* [];
          throw new Error('provider exploded');
        }
      }
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [new ThrowingChatProvider()] }),
      );

      await expect(agent.run('hello')).rejects.toThrow(/provider exploded/);
    });

    it('runStream() propagates execution failure as a rejection', async () => {
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [new MalformedResponseProvider()] }),
      );

      const consume = async (): Promise<void> => {
        for await (const _chunk of agent.runStream('hello')) {
          // consume
        }
      };
      await expect(consume()).rejects.toThrow();
    });
  });

  describe('disposal chain contract', () => {
    it('run() after destroy() rejects with a terminal [LIFECYCLE] error', async () => {
      const agent = new ConversationAgent(createConfig({ aiProviders: [new TrackingProvider()] }));
      await agent.run('warm up');

      await agent.destroy();

      await expect(agent.run('after death')).rejects.toThrow(/\[LIFECYCLE\]/);
    });

    it('runStream() after destroy() rejects with a terminal [LIFECYCLE] error', async () => {
      const agent = new ConversationAgent(createConfig({ aiProviders: [new TrackingProvider()] }));
      await agent.destroy();

      const consume = async (): Promise<void> => {
        for await (const _chunk of agent.runStream('after death')) {
          // consume
        }
      };
      await expect(consume()).rejects.toThrow(/\[LIFECYCLE\]/);
    });

    it('destroy() is idempotent', async () => {
      const agent = new ConversationAgent(createConfig({ aiProviders: [new TrackingProvider()] }));

      const first = await agent.destroy();
      const second = await agent.destroy();

      expect(first.errors).toEqual([]);
      expect(second.errors).toEqual([]);
    });

    it('destroy() disposes every registered plugin via dispose()', async () => {
      const disposed: string[] = [];
      class ResourcePlugin extends AbstractPlugin {
        override name = 'resource-plugin';
        override version = '1.0.0';
        override async dispose(): Promise<void> {
          disposed.push(this.name);
          await super.dispose();
        }
      }
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [new TrackingProvider()], plugins: [new ResourcePlugin()] }),
      );
      await agent.run('warm up');

      await agent.destroy();

      expect(disposed).toEqual(['resource-plugin']);
    });

    it('destroy() awaits the run-queue tail (in-flight run settles first)', async () => {
      const order: string[] = [];
      let reportEntered!: () => void;
      const entered = new Promise<void>((resolve) => {
        reportEntered = resolve;
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      class GatedProvider extends TrackingProvider {
        override async chat(
          messages: TUniversalMessage[],
          options?: IChatOptions,
        ): Promise<TUniversalMessage> {
          reportEntered();
          await gate;
          order.push('run-settled');
          return super.chat(messages, options);
        }
      }
      const agent = new ConversationAgent(createConfig({ aiProviders: [new GatedProvider()] }));

      const running = agent.run('slow');
      await entered;
      const destroyed = agent.destroy().then(() => order.push('destroy-settled'));
      await anotherAgentRunsAndCloses();
      release();
      await destroyed;
      await running;

      expect(order).toEqual(['run-settled', 'destroy-settled']);
    });
  });

  // ----------------------------------------------------------------
  // Run-isolated (stateless) mode
  // ----------------------------------------------------------------
  describe('retainHistory: false', () => {
    it('sends only system + current prompt on every consecutive run (no accumulation)', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({
          aiProviders: [provider],
          systemMessage: 'You are terse.',
          retainHistory: false,
        }),
      );

      await agent.run('First');
      await agent.run('Second');
      await agent.run('Third');

      expect(provider.chatCalls).toHaveLength(3);
      for (const [index, call] of provider.chatCalls.entries()) {
        const roles = call.messages.map((m) => m.role);
        expect(roles).toEqual(['system', 'user']);
        expect(call.messages[1].content).toBe(['First', 'Second', 'Third'][index]);
      }
      // Nothing accumulates on the instance either.
      expect(agent.getHistory()).toEqual([]);
    });

    it('keeps the default accumulating behavior when retainHistory is unset', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      await agent.run('First');
      await agent.run('Second');

      const secondCall = provider.chatCalls[1];
      expect(secondCall.messages.filter((m) => m.role === 'user')).toHaveLength(2);
      expect(agent.getHistory()).toHaveLength(4);
    });

    it('a pre-run injected message is visible to that run and reset afterwards', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(
        createConfig({ aiProviders: [provider], retainHistory: false }),
      );

      agent.injectMessage('user', 'Context: order #42 is delayed.');
      await agent.run('Summarize the context.');

      const call = provider.chatCalls[0];
      expect(call.messages.some((m) => String(m.content).includes('order #42'))).toBe(true);
      expect(agent.getHistory()).toEqual([]);

      // Next run starts clean — the injected context does not leak forward.
      await agent.run('What do you know?');
      const roles = provider.chatCalls[1].messages.map((m) => m.role);
      expect(roles.filter((r) => r === 'user')).toHaveLength(1);
    });
  });

  // ----------------------------------------------------------------
  // Structured output
  // ----------------------------------------------------------------
  describe('structured output', () => {
    // Provider that returns scripted response texts in order, recording chat options.
    class ScriptedTextProvider extends TrackingProvider {
      constructor(private readonly responses: string[]) {
        super();
      }

      override async chat(
        messages: TUniversalMessage[],
        options?: IChatOptions,
      ): Promise<TUniversalMessage> {
        this.chatCalls.push({ messages, options });
        const content = this.responses[this.chatCalls.length - 1];
        if (content === undefined) {
          throw new Error('ScriptedTextProvider ran out of scripted responses');
        }
        return {
          id: `scripted-${this.chatCalls.length}`,
          role: 'assistant',
          content,
          state: 'complete' as const,
          timestamp: new Date(),
        };
      }
    }

    const reportSchema = z.object({ title: z.string(), score: z.number() });

    it('returns the validated typed object and forwards json_schema to the provider', async () => {
      const provider = new ScriptedTextProvider(['{"title": "ok", "score": 42}']);
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      const report = await agent.run('Give me a report.', { output: reportSchema });

      expect(report).toEqual({ title: 'ok', score: 42 });
      const chatOptions = provider.chatCalls[0].options;
      expect(chatOptions?.responseFormat).toEqual(expect.objectContaining({ type: 'json_schema' }));
    });

    it('retries with validation feedback and succeeds on the second attempt', async () => {
      const provider = new ScriptedTextProvider([
        '{"title": "missing score"}',
        '{"title": "ok", "score": 7}',
      ]);
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      const report = await agent.run('Give me a report.', { output: reportSchema });

      expect(report).toEqual({ title: 'ok', score: 7 });
      expect(provider.chatCalls).toHaveLength(2);
      // The retry turn feeds the validation issues back to the model.
      const retryMessages = provider.chatCalls[1].messages;
      const retryInput = retryMessages[retryMessages.length - 1];
      expect(String(retryInput.content)).toContain('did not match the required JSON schema');
      expect(String(retryInput.content)).toContain('score');
    });

    it('throws StructuredOutputError when the retry budget is exhausted', async () => {
      const provider = new ScriptedTextProvider(['not json', 'still not json']);
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      await expect(
        agent.run('Give me a report.', { output: reportSchema, outputRetries: 1 }),
      ).rejects.toThrow(StructuredOutputError);
      expect(provider.chatCalls).toHaveLength(2);
    });

    it('accepts an explicit JSON-schema wrapper', async () => {
      const provider = new ScriptedTextProvider(['{"answer": "yes"}']);
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      const result = await agent.run('Answer.', {
        output: {
          jsonSchema: {
            type: 'object',
            properties: { answer: { type: 'string' } },
            required: ['answer'],
          },
          name: 'answer_schema',
        },
      });

      expect(result).toEqual({ answer: 'yes' });
    });

    it('returns the validated object as the runStream generator return value', async () => {
      class ScriptedStreamProvider extends TrackingProvider {
        // Emits the JSON in two deltas and returns it assembled -- the `onTextDelta` contract. The
        // earlier shape put the pieces only on `chatStream`, so it exercised the deleted engine.
        override async chat(
          messages: TUniversalMessage[],
          options?: IChatOptions,
        ): Promise<TUniversalMessage> {
          this.chatCalls.push({ messages, options });
          options?.onTextDelta?.('{"title": "streamed",');
          options?.onTextDelta?.(' "score": 3}');
          return {
            id: 'scripted-stream',
            role: 'assistant',
            content: '{"title": "streamed", "score": 3}',
            state: 'complete' as const,
            timestamp: new Date(),
          };
        }
      }
      const provider = new ScriptedStreamProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      const stream = agent.runStream('Give me a report.', { output: reportSchema });
      const iterator = stream[Symbol.asyncIterator]();
      const chunks: string[] = [];
      let next = await iterator.next();
      while (!next.done) {
        chunks.push(next.value);
        next = await iterator.next();
      }

      expect(chunks.join('')).toBe('{"title": "streamed", "score": 3}');
      expect(next.value).toEqual({ title: 'streamed', score: 3 });
    });
  });

  // ----------------------------------------------------------------
  // Streaming
  // ----------------------------------------------------------------
  describe('runStream', () => {
    it('should yield chunks from the provider', async () => {
      const agent = new ConversationAgent(createConfig());
      const chunks: string[] = [];

      for await (const chunk of agent.runStream('Tell me something')) {
        chunks.push(chunk);
      }

      expect(chunks.length).toBeGreaterThan(0);
    });

    it('exposes token usage on the committed assistant message from the final usage chunk', async () => {
      const agent = new ConversationAgent(
        createConfig({
          aiProviders: [new UsageStreamProvider()],
          defaultModel: { provider: 'usage-stream-provider', model: 'm' },
        }),
      );

      for await (const _chunk of agent.runStream('hi')) {
        // drain the stream
      }

      const history = agent.getHistory();
      const last = history[history.length - 1];
      expect(last?.role).toBe('assistant');
      expect(last?.metadata?.['inputTokens']).toBe(123);
      expect(last?.metadata?.['outputTokens']).toBe(45);
      expect(last?.metadata?.['usage']).toEqual({
        totalTokens: 168,
        inputTokens: 123,
        outputTokens: 45,
      });
    });
  });

  // ----------------------------------------------------------------
  // Plugin lifecycle hooks
  // ----------------------------------------------------------------
  describe('plugin hooks', () => {
    it('should invoke beforeRun and afterRun hooks on plugins', async () => {
      const plugin = new RecordingPlugin();
      const config = createConfig({ plugins: [plugin] });

      const agent = new ConversationAgent(config);
      await agent.run('Test input');

      expect(plugin.beforeRunCalls).toEqual(['Test input']);
      expect(plugin.afterRunCalls).toHaveLength(1);
      expect(plugin.afterRunCalls[0].input).toBe('Test input');
    });
  });

  // ----------------------------------------------------------------
  // Tool registration
  // ----------------------------------------------------------------
  describe('tool registration', () => {
    it('should register tools from config', async () => {
      const tool = new TrackingTool();
      const config = createConfig({ tools: [tool] });

      const agent = new ConversationAgent(config);
      await agent.run('test');

      const stats = agent.getStats();
      expect(stats.tools).toContain('tracking-tool');
    });

    it('should support updateTools after initialization', async () => {
      const tool1 = new TrackingTool();
      const config = createConfig({ tools: [tool1] });

      const agent = new ConversationAgent(config);
      await agent.run('init');

      const result = await agent.updateTools([new AnotherTool()]);
      expect(result.version).toBe(2);

      const stats = agent.getStats();
      expect(stats.tools).toContain('another-tool');
    });
  });

  // ----------------------------------------------------------------
  // getConfig and setModel
  // ----------------------------------------------------------------
  describe('configuration access', () => {
    it('should return config with getConfig', () => {
      const config = createConfig();
      const agent = new ConversationAgent(config);

      const retrieved = agent.getConfig();
      expect(retrieved.name).toBe('Test Agent');
      expect(retrieved.defaultModel.provider).toBe('tracking-provider');
    });

    it('should update model with setModel', async () => {
      const config = createConfig({
        aiProviders: [new TrackingProvider(), new SecondProvider()],
        defaultModel: {
          provider: 'tracking-provider',
          model: 'model-a',
        },
      });

      const agent = new ConversationAgent(config);
      await agent.run('init');

      agent.setModel({
        provider: 'provider-2',
        model: 'model-b',
        temperature: 0.9,
      });

      const model = agent.getModel();
      expect(model.provider).toBe('provider-2');
      expect(model.model).toBe('model-b');
      expect(model.temperature).toBe(0.9);
    });

    it('should reject setModel with unknown provider', async () => {
      const agent = new ConversationAgent(createConfig());
      await agent.run('init');

      expect(() =>
        agent.setModel({
          provider: 'nonexistent',
          model: 'x',
        }),
      ).toThrow(ConfigurationError);
    });
  });

  // ----------------------------------------------------------------
  // Statistics
  // ----------------------------------------------------------------
  describe('getStats', () => {
    it('should include all expected fields', async () => {
      const agent = new ConversationAgent(createConfig());
      await agent.run('test');

      const stats = agent.getStats();
      expect(stats.name).toBe('Test Agent');
      expect(stats.providers).toContain('tracking-provider');
      expect(stats.conversationId).toMatch(/^conv_/);
      expect(typeof stats.uptime).toBe('number');
      expect(stats.historyLength).toBe(2); // 1 user + 1 assistant
    });
  });

  // ----------------------------------------------------------------
  // Destroy and cleanup
  // ----------------------------------------------------------------
  describe('destroy', () => {
    it('should clean up resources without error', async () => {
      const agent = new ConversationAgent(createConfig());
      await agent.run('test');

      const result = await agent.destroy();
      expect(result.errors).toEqual([]);
    });

    it('should be safe to call destroy before any run', async () => {
      const agent = new ConversationAgent(createConfig());
      await expect(agent.destroy()).resolves.toEqual({ errors: [] });
    });

    it('resolves with collected errors when a cleanup step fails (best-effort)', async () => {
      class FailingCleanupPlugin extends AbstractPlugin {
        override readonly name = 'failing-cleanup-plugin';
        override readonly version = '1.0.0';
        override async unsubscribeFromModuleEvents(): Promise<void> {
          throw new Error('cleanup boom');
        }
      }
      class HealthyCleanupPlugin extends AbstractPlugin {
        override readonly name = 'healthy-cleanup-plugin';
        override readonly version = '1.0.0';
        unsubscribed = false;
        override async unsubscribeFromModuleEvents(): Promise<void> {
          this.unsubscribed = true;
        }
      }
      const healthy = new HealthyCleanupPlugin();
      const agent = new ConversationAgent(
        createConfig({ plugins: [new FailingCleanupPlugin(), healthy] }),
      );
      await agent.run('test');

      // Never rejects — safe to fire-and-forget; the failure comes back in the result.
      const result = await agent.destroy();
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].message).toBe('cleanup boom');
      // Remaining cleanup steps still ran (no early abort of the disposal sequence).
      expect(healthy.unsubscribed).toBe(true);
    });
  });

  // ----------------------------------------------------------------
  // Conversation ID
  // ----------------------------------------------------------------
  describe('conversation ID', () => {
    it('should use provided conversationId from config', async () => {
      const config = createConfig({ conversationId: 'custom-conv-123' });
      const agent = new ConversationAgent(config);
      await agent.run('test');

      const stats = agent.getStats();
      expect(stats.conversationId).toBe('custom-conv-123');
    });

    it('should generate unique IDs when not provided', async () => {
      const r1 = new ConversationAgent(createConfig());
      const r2 = new ConversationAgent(createConfig());
      await r1.run('a');
      await r2.run('b');

      expect(r1.getStats().conversationId).not.toBe(r2.getStats().conversationId);
    });
  });

  // ----------------------------------------------------------------
  // injectMessage
  // ----------------------------------------------------------------
  describe('injectMessage', () => {
    it('should inject assistant message into history without running', () => {
      const agent = new ConversationAgent(createConfig());
      agent.injectMessage('assistant', 'injected summary');

      const history = agent.getHistory();
      expect(history.length).toBe(1);
      expect(history[0].role).toBe('assistant');
      expect(history[0].content).toBe('injected summary');
    });

    it('should inject system message into history', () => {
      const agent = new ConversationAgent(createConfig());
      agent.injectMessage('system', 'system context');

      const history = agent.getHistory();
      expect(history.length).toBe(1);
      expect(history[0].role).toBe('system');
    });

    it('should inject user message into history', () => {
      const agent = new ConversationAgent(createConfig());
      agent.injectMessage('user', 'user question');

      const history = agent.getHistory();
      expect(history.length).toBe(1);
      expect(history[0].role).toBe('user');
    });

    it('injected message is visible to subsequent run()', async () => {
      const provider = new TrackingProvider();
      const agent = new ConversationAgent(createConfig({ aiProviders: [provider] }));

      agent.injectMessage('assistant', '[Context Summary] previous conversation');
      await agent.run('continue');

      // Provider should receive the injected message + user message
      const lastCall = provider.chatCalls[provider.chatCalls.length - 1];
      const messages = lastCall?.messages ?? [];
      expect(messages.some((m) => m.content === '[Context Summary] previous conversation')).toBe(
        true,
      );
      expect(messages.some((m) => m.content === 'continue')).toBe(true);
    });
  });
});
