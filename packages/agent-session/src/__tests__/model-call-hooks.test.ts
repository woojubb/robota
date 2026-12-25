/**
 * PreModelCall / PostModelCall fire from the turn owner's provider-call
 * execution events, exactly once per round, via the shared `runHooks` / `hookTypeExecutors` path.
 *
 * - `provider_request` → `PreModelCall`
 * - `provider_response_normalized` → `PostModelCall` (the SINGLE canonical source — NOT
 *   `provider_response_raw`, which would double-fire per round)
 *
 * Both are INFORMATIONAL-ONLY: `onExecutionEvent` is void/un-awaited, so a hook returning exit-code-2
 * cannot block or mutate the run.
 */

import { createUserMessage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { BackgroundHooks } from '../background-hooks.js';
import { ContextWindowTracker } from '../context-window-tracker.js';
import { executeRun } from '../session-run.js';

import type { IRunContext } from '../session-run.js';
import type {
  IAIProvider,
  IHookInput,
  THookOutcome,
  IHookTypeExecutor,
  ConversationAgent,
  THooksConfig,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

/** A command executor that records every hook input it receives; returns the configured exit code. */
function makeRecordingExecutor(exitCode = 0): {
  executor: IHookTypeExecutor;
  inputs: IHookInput[];
  /** Handed the hooks the run fires without awaiting them. */
  background: BackgroundHooks;
} {
  const inputs: IHookInput[] = [];
  const executor: IHookTypeExecutor = {
    type: 'command',
    execute: vi.fn(async (_def, input: IHookInput): Promise<THookOutcome> => {
      inputs.push(input);
      return exitCode === 2
        ? { outcome: 'deny', source: 'command', reason: 'denied' }
        : { outcome: 'allow', source: 'command', stdout: '' };
    }),
  };
  return { executor, inputs, background: new BackgroundHooks() };
}

/**
 * Fake ConversationAgent whose `run()` drives, per round, the real provider-call event sequence emitted by
 * `execution-round-streaming.ts`: `provider_request`, then `provider_response_raw`, then
 * `provider_response_normalized`.
 */
function createFakeConversationAgent(rounds: number): ConversationAgent {
  const messages: TUniversalMessage[] = [];
  const run = vi.fn(
    async (
      message: string,
      options?: { onExecutionEvent?: (event: string, data: Record<string, unknown>) => void },
    ): Promise<string> => {
      messages.push(createUserMessage(message));
      for (let r = 0; r < rounds; r++) {
        options?.onExecutionEvent?.('provider_request', {
          round: r,
          provider: 'fake-provider',
          model: 'fake-model',
        });
        options?.onExecutionEvent?.('provider_response_raw', { round: r });
        options?.onExecutionEvent?.('provider_response_normalized', { round: r });
      }
      return 'final response';
    },
  );
  return {
    getHistory: (): TUniversalMessage[] => [...messages],
    run,
  } as unknown as ConversationAgent;
}

function createProvider(): IAIProvider {
  return {
    name: 'fake-provider',
    version: '1.0.0',
    chat: vi.fn(),
    generateResponse: vi.fn(),
    supportsTools: () => true,
    validateConfig: () => true,
  } as unknown as IAIProvider;
}

function createContext(
  agent: ConversationAgent,
  hooks: THooksConfig,
  hookTypeExecutors: IHookTypeExecutor[],
  background: BackgroundHooks,
): IRunContext {
  return {
    sessionId: 'test-session',
    cwd: '/tmp/test',
    model: 'test-model',
    effort: 'high',
    agent,
    aiProvider: createProvider(),
    contextTracker: new ContextWindowTracker(() => undefined, false),
    hooks: hooks as unknown as Record<string, unknown>,
    hookTypeExecutors,
    trackBackground: background.track,
    sessionStartStdout: '',
    log: vi.fn(),
    compact: vi.fn(async () => {}),
    persistSession: vi.fn(),
    getSessionStore: () => false,
    clearSessionStartStdout: vi.fn(),
  };
}

describe('model-call hook events', () => {
  it('fires PreModelCall once per round on provider_request', async () => {
    const { executor, inputs, background } = makeRecordingExecutor();
    const hooks: THooksConfig = {
      PreModelCall: [{ matcher: '', hooks: [{ type: 'command', command: 'noop' }] }],
    };
    const ctx = createContext(createFakeConversationAgent(2), hooks, [executor], background);

    await executeRun('hello', undefined, ctx, new AbortController().signal);
    await background.whenSettled();

    const pre = inputs.filter((i) => i.hook_event_name === 'PreModelCall');
    expect(pre).toHaveLength(2);
    expect(pre[0]!.model).toBe('fake-model');
    expect(pre[0]!.provider).toBe('fake-provider');
    expect(pre[0]!.effort).toBe('high');
  });

  it('fires PostModelCall on provider_response_normalized ONLY — no double-fire on raw', async () => {
    const { executor, inputs, background } = makeRecordingExecutor();
    const hooks: THooksConfig = {
      PostModelCall: [{ matcher: '', hooks: [{ type: 'command', command: 'noop' }] }],
    };
    const ctx = createContext(createFakeConversationAgent(3), hooks, [executor], background);

    await executeRun('hello', undefined, ctx, new AbortController().signal);
    await background.whenSettled();

    const post = inputs.filter((i) => i.hook_event_name === 'PostModelCall');
    // 3 rounds → exactly 3, proving it did NOT also fire on the 3 provider_response_raw events.
    expect(post).toHaveLength(3);
  });

  it('closes each model call on a round that moved to another model', async () => {
    const { executor, inputs, background } = makeRecordingExecutor();
    const hooks: THooksConfig = {
      PreModelCall: [{ matcher: '', hooks: [{ type: 'command', command: 'noop' }] }],
      PostModelCall: [{ matcher: '', hooks: [{ type: 'command', command: 'noop' }] }],
    };
    const agent = {
      getHistory: (): TUniversalMessage[] => [],
      run: vi.fn(
        async (
          _message: string,
          options?: { onExecutionEvent?: (event: string, data: Record<string, unknown>) => void },
        ): Promise<string> => {
          const emit = options?.onExecutionEvent;
          emit?.('provider_request', { round: 1, provider: 'anthropic', model: 'primary' });
          emit?.('provider_fallback', {
            round: 1,
            fromProvider: 'anthropic',
            fromModel: 'primary',
            toProvider: 'openai',
            toModel: 'fallback',
            reason: 'overloaded',
          });
          emit?.('provider_request', { round: 1, provider: 'openai', model: 'fallback' });
          emit?.('provider_response_normalized', { round: 1 });
          return 'final response';
        },
      ),
    } as unknown as ConversationAgent;
    const ctx = createContext(agent, hooks, [executor], background);

    await executeRun('hello', undefined, ctx, new AbortController().signal);
    await background.whenSettled();

    expect(inputs.map((input) => `${input.hook_event_name}:${input.model}`)).toEqual([
      'PreModelCall:primary',
      'PostModelCall:primary',
      'PreModelCall:fallback',
      'PostModelCall:fallback',
    ]);
  });

  it('is informational-only: an exit-code-2 hook does not block or mutate the run', async () => {
    const { executor, background } = makeRecordingExecutor(2);
    const hooks: THooksConfig = {
      PreModelCall: [{ matcher: '', hooks: [{ type: 'command', command: 'deny' }] }],
      PostModelCall: [{ matcher: '', hooks: [{ type: 'command', command: 'deny' }] }],
    };
    const ctx = createContext(createFakeConversationAgent(1), hooks, [executor], background);

    const response = await executeRun('hello', undefined, ctx, new AbortController().signal);
    await background.whenSettled();

    // The run completed normally; the "deny" hook result was never consulted for gating.
    expect(response).toBe('final response');
  });
});
