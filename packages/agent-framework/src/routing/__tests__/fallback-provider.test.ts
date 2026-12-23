import {
  AuthenticationError,
  NetworkError,
  ProviderError,
  RateLimitError,
} from '@robota-sdk/agent-core';
import { describe, expect, it } from 'vitest';
import { ExecutionCapabilityError } from '@robota-sdk/agent-core';

import { FallbackProvider } from '../fallback-provider.js';

import type { IFallbackModelTarget } from '../fallback-provider.js';
import type {
  IAIProvider,
  IChatOptions,
  IModelFallbackNotice,
  IModelLimits,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

type TBehavior = (options: IChatOptions) => Promise<TUniversalMessage>;

function reply(content: string): TUniversalMessage {
  return {
    id: `r-${content}`,
    role: 'assistant',
    content,
    timestamp: new Date(),
    state: 'complete',
  };
}

/** A provider whose answers are scripted one call at a time; the last script repeats. */
class ScriptedProvider implements IAIProvider {
  readonly version = '1.0.0';
  readonly calls: Array<{ messages: TUniversalMessage[]; options: IChatOptions }> = [];
  private readonly script: TBehavior[];
  /** What this instance states about each model, by ID; nothing for a model it lists no row for. */
  limits: Record<string, IModelLimits> = {};

  constructor(
    readonly name: string,
    ...script: TBehavior[]
  ) {
    this.script = script.length > 0 ? script : [async () => reply(name)];
  }

  async chat(
    messages: TUniversalMessage[],
    options: IChatOptions = {},
  ): Promise<TUniversalMessage> {
    this.calls.push({ messages, options });
    const behavior = this.script[Math.min(this.calls.length - 1, this.script.length - 1)]!;
    return behavior(options);
  }

  modelLimits(model: string): IModelLimits | undefined {
    return this.limits[model];
  }

  generateResponse(): never {
    throw new Error('not used');
  }

  supportsTools(): boolean {
    return true;
  }

  validateConfig(): boolean {
    return true;
  }
}

const fail =
  (error: unknown): TBehavior =>
  async () => {
    throw error;
  };
const answer =
  (content: string): TBehavior =>
  async () =>
    reply(content);

const overloaded = (): ProviderError =>
  new ProviderError('overloaded', 'anthropic', undefined, undefined, {
    status: 529,
    type: 'overloaded_error',
  });
const unavailable = (): ProviderError =>
  new ProviderError('service unavailable', 'anthropic', undefined, undefined, { status: 503 });

const MESSAGES: TUniversalMessage[] = [
  { id: 'u1', role: 'user', content: 'hello', timestamp: new Date(), state: 'complete' },
];

function target(provider: IAIProvider, model: string): IFallbackModelTarget {
  return { ref: { provider: provider.name, model }, create: () => provider };
}

describe('FallbackProvider', () => {
  it('does not silently move past an unsupported managed provider to another model', async () => {
    const primary = new ScriptedProvider('primary', fail(unavailable()));
    const next = new ScriptedProvider('paid', answer('unexpected'));
    const provider = new FallbackProvider(primary, [
      {
        ref: { provider: 'managed', model: 'managed-model' },
        create: () => {
          throw new ExecutionCapabilityError('managed', 'modelRequests', 'a model fallback chain');
        },
      },
      target(next, 'paid-model'),
    ]);
    await expect(provider.chat(MESSAGES, { model: 'primary-model' })).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
    });
    expect(next.calls).toHaveLength(0);
  });
  it('closes and disposes a fallback built after asynchronous host credential resolution', async () => {
    const primary = new ScriptedProvider('primary', fail(overloaded()));
    let closed = 0;
    let disposed = 0;
    const fallback = Object.assign(new ScriptedProvider('stored'), {
      close: async () => {
        closed++;
      },
      dispose: async () => {
        disposed++;
      },
    });
    const provider = new FallbackProvider(primary, [
      {
        ref: { provider: 'stored', model: 'stored-model' },
        create: () => {
          throw new Error('Host resolution is required');
        },
        createAsync: async () => fallback,
      },
    ]);
    await expect(provider.chat(MESSAGES, { model: 'primary-model' })).resolves.toMatchObject({
      content: 'stored',
    });
    await provider.close();
    await provider.dispose();
    expect(closed).toBe(1);
    expect(disposed).toBe(1);
  });
  it.each([
    ['an overload (529)', overloaded],
    ['a 503', unavailable],
  ])('moves to the next entry on %s and says so', async (_label, error) => {
    const primary = new ScriptedProvider('anthropic', fail(error()));
    const next = new ScriptedProvider('openai', answer('from next'));
    const provider = new FallbackProvider(primary, [target(next, 'gpt-next')]);
    const notices: IModelFallbackNotice[] = [];

    const response = await provider.chat(MESSAGES, {
      model: 'claude-primary',
      onModelFallback: (notice) => notices.push(notice),
    });

    expect(response.content).toBe('from next');
    expect(next.calls[0]?.options.model).toBe('gpt-next');
    expect(notices).toEqual([
      {
        from: { provider: 'anthropic', model: 'claude-primary' },
        to: { provider: 'openai', model: 'gpt-next' },
        reason: expect.stringMatching(/overloaded|service-unavailable/),
      },
    ]);
  });

  it.each([
    [
      'authentication (401)',
      () => new ProviderError('bad key', 'x', undefined, undefined, { status: 401 }),
    ],
    ['an AuthenticationError', () => new AuthenticationError('bad key', 'x')],
    ['a rate limit (429)', () => new RateLimitError('slow down', undefined, 'x')],
    ['a network failure', () => new NetworkError('socket closed')],
    [
      'a bad request (400)',
      () => new ProviderError('bad', 'x', undefined, undefined, { status: 400 }),
    ],
    [
      'a payload too large (413)',
      () => new ProviderError('big', 'x', undefined, undefined, { status: 413 }),
    ],
    ['billing (402)', () => new ProviderError('pay', 'x', undefined, undefined, { status: 402 })],
  ])('does not move on %s', async (_label, error) => {
    const thrown = error();
    const primary = new ScriptedProvider('anthropic', fail(thrown));
    const next = new ScriptedProvider('openai');
    const provider = new FallbackProvider(primary, [target(next, 'gpt-next')]);

    await expect(provider.chat(MESSAGES, { model: 'claude-primary' })).rejects.toBe(thrown);
    expect(next.calls).toHaveLength(0);
  });

  it('does not move when the caller aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const thrown = overloaded();
    const primary = new ScriptedProvider('anthropic', fail(thrown));
    const next = new ScriptedProvider('openai');
    const provider = new FallbackProvider(primary, [target(next, 'gpt-next')]);

    await expect(
      provider.chat(MESSAGES, { model: 'claude-primary', signal: controller.signal }),
    ).rejects.toBe(thrown);
    expect(next.calls).toHaveLength(0);
  });

  it('does not move once output has streamed, because it cannot be taken back', async () => {
    const thrown = overloaded();
    const primary = new ScriptedProvider('anthropic', async (options) => {
      options.onTextDelta?.('partial answer');
      throw thrown;
    });
    const next = new ScriptedProvider('openai');
    const provider = new FallbackProvider(primary, [target(next, 'gpt-next')]);
    const deltas: string[] = [];

    await expect(
      provider.chat(MESSAGES, { model: 'claude-primary', onTextDelta: (d) => deltas.push(d) }),
    ).rejects.toBe(thrown);
    expect(deltas).toEqual(['partial answer']);
    expect(next.calls).toHaveLength(0);
  });

  it('still moves when only reasoning had streamed, and the next model reasons after it', async () => {
    const primary = new ScriptedProvider('anthropic', async (options) => {
      options.onThinkingDelta?.('primary thought');
      throw overloaded();
    });
    const next = new ScriptedProvider('openai', async (options) => {
      options.onThinkingDelta?.('next thought');
      return reply('from next');
    });
    const provider = new FallbackProvider(primary, [target(next, 'gpt-next')]);
    const thoughts: string[] = [];

    await expect(
      provider.chat(MESSAGES, {
        model: 'claude-primary',
        onTextDelta: () => {},
        onThinkingDelta: (delta) => thoughts.push(delta),
      }),
    ).resolves.toMatchObject({ content: 'from next' });
    expect(thoughts).toEqual(['primary thought', 'next thought']);
  });

  it('falls through an entry that cannot be built to the next one', async () => {
    const primary = new ScriptedProvider('anthropic', fail(overloaded()));
    const last = new ScriptedProvider('gemini', answer('from last'));
    const unreachable: string[] = [];
    const provider = new FallbackProvider(
      primary,
      [
        {
          ref: { provider: 'openai', model: 'gpt-missing-key' },
          create: () => {
            throw new Error('OPENAI_API_KEY is not set');
          },
        },
        target(last, 'gemini-last'),
      ],
      { onUnreachable: (entry) => unreachable.push(entry.ref.model) },
    );
    const notices: IModelFallbackNotice[] = [];

    const response = await provider.chat(MESSAGES, {
      model: 'claude-primary',
      onModelFallback: (notice) => notices.push(notice),
    });

    expect(response.content).toBe('from last');
    expect(unreachable).toEqual(['gpt-missing-key']);
    expect(notices.map((notice) => notice.to.model)).toEqual(['gemini-last']);
    expect(notices[0]?.from.model).toBe('claude-primary');
  });

  it('rethrows the last real failure when every entry is exhausted', async () => {
    const thrown = overloaded();
    const primary = new ScriptedProvider('anthropic', fail(thrown));
    const provider = new FallbackProvider(primary, [
      {
        ref: { provider: 'openai', model: 'gpt-missing-key' },
        create: () => {
          throw new Error('no key');
        },
      },
    ]);

    await expect(provider.chat(MESSAGES, { model: 'claude-primary' })).rejects.toBe(thrown);
  });

  it('keeps the rest of a run on the model that accepted it, and starts the next run on the primary', async () => {
    const primary = new ScriptedProvider('anthropic', fail(overloaded()), answer('primary again'));
    const next = new ScriptedProvider('openai', answer('next'));
    const provider = new FallbackProvider(primary, [target(next, 'gpt-next')]);

    await provider.chat(MESSAGES, { model: 'claude-primary', executionId: 'run-1' });
    expect(provider.resolveModelRoute('claude-primary', 'run-1')).toEqual({
      provider: 'openai',
      model: 'gpt-next',
    });
    const secondRound = await provider.chat(MESSAGES, {
      model: 'claude-primary',
      executionId: 'run-1',
    });
    expect(secondRound.content).toBe('next');
    expect(primary.calls).toHaveLength(1);

    expect(provider.resolveModelRoute('claude-primary', 'run-2')).toEqual({
      provider: 'anthropic',
      model: 'claude-primary',
    });
    const nextRun = await provider.chat(MESSAGES, {
      model: 'claude-primary',
      executionId: 'run-2',
    });
    expect(nextRun.content).toBe('primary again');
    expect(primary.calls).toHaveLength(2);
  });

  it('hands the next model the same messages, without the primary vendor’s own options', async () => {
    const primary = new ScriptedProvider('anthropic', fail(overloaded()));
    const next = new ScriptedProvider('openai');
    const provider = new FallbackProvider(primary, [target(next, 'gpt-next')]);
    const tools = [
      {
        name: 'Read',
        description: 'read',
        parameters: { type: 'object' as const, properties: {} },
      },
    ];

    await provider.chat(MESSAGES, {
      model: 'claude-primary',
      tools,
      temperature: 0.2,
      nativeWebTools: { webSearch: true },
      anthropic: { topK: 3 },
      preserveContextWindow: false,
      onModelFallback: () => undefined,
    });

    const sent = next.calls[0]!;
    expect(sent.messages).toBe(primary.calls[0]!.messages);
    expect(sent.options.tools).toEqual(tools);
    expect(sent.options.temperature).toBe(0.2);
    expect(sent.options).not.toHaveProperty('nativeWebTools');
    expect(sent.options).not.toHaveProperty('anthropic');
    expect(sent.options).not.toHaveProperty('onModelFallback');
    expect(primary.calls[0]!.options.nativeWebTools).toEqual({ webSearch: true });
  });

  it('carries a withheld hosted tool to the next model, and drops only a required one', async () => {
    const primary = new ScriptedProvider('anthropic', fail(overloaded()));
    const next = new ScriptedProvider('qwen');
    const provider = new FallbackProvider(primary, [target(next, 'qwen-next')]);

    // A peer turn withholds hosted tools; the next model must not get them back by default.
    await provider.chat(MESSAGES, {
      model: 'claude-primary',
      nativeWebTools: { webSearch: false, webFetch: false },
    });
    expect(next.calls[0]!.options.nativeWebTools).toEqual({ webSearch: false, webFetch: false });
  });

  it('passes a session’s server-tool hook to the primary, the one model given hosted tools', () => {
    const primary = Object.assign(new ScriptedProvider('anthropic'), {
      onServerToolUse: undefined as unknown,
    });
    const provider = new FallbackProvider(primary, [target(new ScriptedProvider('openai'), 'gpt')]);
    const hook = (): void => undefined;

    expect('onServerToolUse' in provider).toBe(true);
    (provider as unknown as { onServerToolUse: unknown }).onServerToolUse = hook;
    expect(primary.onServerToolUse).toBe(hook);
  });

  describe('when the request must keep its context window (compaction)', () => {
    it('accepts a candidate of another vendor whose declared window is large enough, and passes over smaller or silent ones', async () => {
      const primary = new ScriptedProvider('anthropic', fail(overloaded()));
      primary.limits = { 'claude-primary': { contextWindow: 200_000 } };
      const small = new ScriptedProvider('openai');
      small.limits = { 'small-model': { contextWindow: 32_000 } };
      const silent = new ScriptedProvider('gemini');
      const large = new ScriptedProvider('other-vendor', answer('large'));
      large.limits = { 'large-model': { contextWindow: 1_000_000 } };
      const notices: IModelFallbackNotice[] = [];
      const provider = new FallbackProvider(
        primary,
        [
          target(small, 'small-model'),
          target(silent, 'mystery-model'),
          target(large, 'large-model'),
        ],
        { onFallback: (notice) => notices.push(notice) },
      );

      const response = await provider.chat(MESSAGES, {
        model: 'claude-primary',
        preserveContextWindow: true,
      });

      expect(response.content).toBe('large');
      expect(small.calls).toHaveLength(0);
      expect(silent.calls).toHaveLength(0);
      expect(notices).toEqual([
        {
          from: { provider: 'anthropic', model: 'claude-primary' },
          to: { provider: 'other-vendor', model: 'large-model' },
          reason: expect.anything(),
        },
      ]);
    });

    it('does not report a passed-over candidate as unreachable or as a fallback, and rethrows the failure', async () => {
      const thrown = overloaded();
      const primary = new ScriptedProvider('anthropic', fail(thrown));
      primary.limits = { 'claude-primary': { contextWindow: 200_000 } };
      const small = new ScriptedProvider('openai');
      small.limits = { 'small-model': { contextWindow: 32_000 } };
      const unreachable: string[] = [];
      const notices: IModelFallbackNotice[] = [];
      const provider = new FallbackProvider(primary, [target(small, 'small-model')], {
        onUnreachable: (entry) => unreachable.push(entry.ref.model),
        onFallback: (notice) => notices.push(notice),
      });

      await expect(
        provider.chat(MESSAGES, {
          model: 'claude-primary',
          preserveContextWindow: true,
          onModelFallback: (notice) => notices.push(notice),
        }),
      ).rejects.toBe(thrown);
      expect(unreachable).toEqual([]);
      expect(notices).toEqual([]);
      expect(small.calls).toHaveLength(0);
    });

    it('passes over a candidate that accepts less input than the primary, whatever its window', async () => {
      const thrown = overloaded();
      const primary = new ScriptedProvider('anthropic', fail(thrown));
      primary.limits = { 'claude-primary': { contextWindow: 400_000 } };
      const less = new ScriptedProvider('openai', answer('less'));
      less.limits = { 'less-input': { contextWindow: 400_000, maxInput: 272_000 } };
      const provider = new FallbackProvider(primary, [target(less, 'less-input')]);

      await expect(
        provider.chat(MESSAGES, { model: 'claude-primary', preserveContextWindow: true }),
      ).rejects.toBe(thrown);
      expect(less.calls).toHaveLength(0);
    });

    it('does not move at all when the requested model’s window is unknown', async () => {
      const thrown = overloaded();
      const primary = new ScriptedProvider('anthropic', fail(thrown));
      const large = new ScriptedProvider('openai-large', answer('large'));
      large.limits = { 'large-model': { contextWindow: 1_000_000 } };
      const provider = new FallbackProvider(primary, [target(large, 'large-model')]);

      await expect(
        provider.chat(MESSAGES, { model: 'unregistered-primary', preserveContextWindow: true }),
      ).rejects.toBe(thrown);
      expect(large.calls).toHaveLength(0);
    });

    it('a normal turn may still use a smaller window', async () => {
      const primary = new ScriptedProvider('anthropic', fail(overloaded()));
      const small = new ScriptedProvider('openai', answer('small'));
      const provider = new FallbackProvider(primary, [target(small, 'small-model')]);

      const response = await provider.chat(MESSAGES, { model: 'claude-primary' });
      expect(response.content).toBe('small');
    });
  });

  describe('the model facts it states for a run', () => {
    it('answers for the fallback instance after the run moved, and for the primary without a run', async () => {
      const primary = new ScriptedProvider('anthropic', fail(overloaded()));
      primary.limits = { 'claude-primary': { contextWindow: 200_000 } };
      const next = new ScriptedProvider('openai', answer('next'));
      next.limits = { 'gpt-next': { contextWindow: 400_000, maxOutput: 8_000 } };
      const provider = new FallbackProvider(primary, [target(next, 'gpt-next')]);

      expect(provider.modelLimits('claude-primary', 'run-1')).toEqual({ contextWindow: 200_000 });
      await provider.chat(MESSAGES, { model: 'claude-primary', executionId: 'run-1' });

      expect(provider.modelLimits('claude-primary', 'run-1')).toEqual({
        contextWindow: 400_000,
        maxOutput: 8_000,
      });
      expect(provider.modelLimits('claude-primary', 'run-2')).toEqual({ contextWindow: 200_000 });
      expect(provider.modelLimits('claude-primary')).toEqual({ contextWindow: 200_000 });
      expect(provider.modelPrice('claude-primary', 'run-1')).toBeUndefined();
    });
  });
});
