/**
 * `executeRun` must emit context-window updates per agentic round
 * (on `assistant_message_committed`), not only at the start and end of a turn, so the
 * TUI status bar's `Context:` value climbs live during a multi-round turn.
 */

import { createUserMessage } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';

import { ContextWindowTracker } from '../context-window-tracker.js';
import { executeRun } from '../session-run.js';

import type { IRunContext } from '../session-run.js';
import type {
  IAIProvider,
  IContextWindowState,
  ConversationAgent,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

function assistantMessage(id: string, contentLength: number): TUniversalMessage {
  return {
    id,
    role: 'assistant',
    content: 'x'.repeat(contentLength),
    timestamp: new Date(),
    state: 'complete',
  } as TUniversalMessage;
}

/**
 * Fake ConversationAgent whose `run()` drives `onExecutionEvent('assistant_message_committed', …)`
 * `rounds` times, pushing a growing assistant message each round so the context tracker's
 * usedTokens is non-decreasing across emissions.
 */
function createFakeConversationAgent(rounds: number): {
  agent: ConversationAgent;
  run: ReturnType<typeof vi.fn>;
} {
  const messages: TUniversalMessage[] = [];
  const run = vi.fn(
    async (
      message: string,
      options?: { onExecutionEvent?: (event: string, data: Record<string, unknown>) => void },
    ): Promise<string> => {
      messages.push(createUserMessage(message));
      for (let r = 0; r < rounds; r++) {
        // Non-round noise that must NOT trigger a context emission.
        options?.onExecutionEvent?.('provider_request', { round: r });
        messages.push(assistantMessage(`assistant_${r}`, 200 * (r + 1)));
        options?.onExecutionEvent?.('assistant_message_committed', { round: r });
        options?.onExecutionEvent?.('history_mutation', { round: r });
      }
      return 'final response';
    },
  );
  const agent = {
    getHistory: (): TUniversalMessage[] => [...messages],
    run,
  } as unknown as ConversationAgent;
  return { agent, run };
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
  onContextUpdate: (state: IContextWindowState) => void,
): IRunContext {
  return {
    sessionId: 'test-session',
    cwd: '/tmp/test',
    model: 'test-model',
    agent,
    aiProvider: createProvider(),
    // autoCompactThreshold=false so executeRun never tries to compact in this test.
    contextTracker: new ContextWindowTracker('test-model', undefined, false),
    hooks: undefined,
    hookTypeExecutors: [],
    sessionStartStdout: '',
    log: vi.fn(),
    compact: vi.fn(async () => {}),
    persistSession: vi.fn(),
    getSessionStore: () => false,
    clearSessionStartStdout: vi.fn(),
    onContextUpdate,
  };
}

describe('executeRun real-time context updates', () => {
  it('forwards only content-free provider completion fields to the session event owner', async () => {
    const { agent, run } = createFakeConversationAgent(0);
    run.mockImplementation(
      async (
        _message: string,
        options?: { onExecutionEvent?: (event: string, data: Record<string, unknown>) => void },
      ) => {
        options?.onExecutionEvent?.('provider_call_completed', {
          round: 2,
          startedAt: '2026-09-24T00:00:59.100Z',
          endedAt: '2026-09-24T00:00:59.900Z',
          outcome: 'failure',
          callId: '123e4567-e89b-42d3-a456-426614174000',
          disposition: 'invoked',
          providerId: 'openai',
          modelId: 'gpt-4o',
          usageProvenance: 'complete',
          promptTokens: 100,
          completionTokens: 50,
          totalTokens: 150,
          messages: ['private prompt'],
          response: 'private response',
        });
        return 'done';
      },
    );
    const ctx = createContext(agent, () => {});
    const emit = vi.fn();
    ctx.emitProviderCallCompleted = emit;

    await executeRun('hello', undefined, ctx, new AbortController().signal);

    expect(emit).toHaveBeenCalledExactlyOnceWith({
      round: 2,
      startedAt: '2026-09-24T00:00:59.100Z',
      endedAt: '2026-09-24T00:00:59.900Z',
      outcome: 'failure',
      callId: '123e4567-e89b-42d3-a456-426614174000',
      disposition: 'invoked',
      providerId: 'openai',
      modelId: 'gpt-4o',
      usageProvenance: 'complete',
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
    });
  });

  it('forwards cache read and write counts that fit in the prompt, and neither when they do not', async () => {
    const { agent, run } = createFakeConversationAgent(0);
    const completion = {
      round: 1,
      startedAt: '2026-09-24T00:00:59.100Z',
      endedAt: '2026-09-24T00:00:59.900Z',
      outcome: 'success',
      usageProvenance: 'complete',
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
    };
    const variants: Array<Record<string, unknown>> = [
      { cacheReadTokens: 60, cacheWriteTokens: 40 },
      { cacheReadTokens: 60, cacheWriteTokens: 41 },
      { cacheReadTokens: -1 },
      { cacheWriteTokens: 1.5 },
      { cacheReadTokens: 30 },
    ];
    run.mockImplementation(
      async (
        _message: string,
        options?: { onExecutionEvent?: (event: string, data: Record<string, unknown>) => void },
      ) => {
        for (const variant of variants) {
          options?.onExecutionEvent?.('provider_call_completed', { ...completion, ...variant });
        }
        options?.onExecutionEvent?.('provider_call_completed', {
          ...completion,
          usageProvenance: 'partial',
          cacheReadTokens: 10,
        });
        return 'done';
      },
    );
    const ctx = createContext(agent, () => {});
    const emit = vi.fn();
    ctx.emitProviderCallCompleted = emit;

    await executeRun('hello', undefined, ctx, new AbortController().signal);

    const forwarded = emit.mock.calls.map(([observation]) => ({
      read: observation.cacheReadTokens,
      write: observation.cacheWriteTokens,
    }));
    expect(forwarded).toEqual([
      { read: 60, write: 40 },
      { read: undefined, write: undefined },
      { read: undefined, write: undefined },
      { read: undefined, write: undefined },
      { read: 30, write: undefined },
      { read: undefined, write: undefined },
    ]);
  });

  it('forwards providerRequestId only for an invoked call, never a non-string value', async () => {
    const { agent, run } = createFakeConversationAgent(0);
    run.mockImplementation(
      async (
        _message: string,
        options?: { onExecutionEvent?: (event: string, data: Record<string, unknown>) => void },
      ) => {
        options?.onExecutionEvent?.('provider_call_completed', {
          round: 1,
          startedAt: '2026-09-24T00:00:59.100Z',
          endedAt: '2026-09-24T00:00:59.900Z',
          outcome: 'success',
          disposition: 'invoked',
          providerRequestId: 'req_abc123',
        });
        options?.onExecutionEvent?.('provider_call_completed', {
          round: 2,
          startedAt: '2026-09-24T00:00:59.100Z',
          endedAt: '2026-09-24T00:00:59.900Z',
          outcome: 'success',
          disposition: 'cache-hit',
          providerRequestId: 'req_should_not_forward',
        });
        options?.onExecutionEvent?.('provider_call_completed', {
          round: 3,
          startedAt: '2026-09-24T00:00:59.100Z',
          endedAt: '2026-09-24T00:00:59.900Z',
          outcome: 'success',
          disposition: 'invoked',
          providerRequestId: 42,
        });
        return 'done';
      },
    );
    const ctx = createContext(agent, () => {});
    const emit = vi.fn();
    ctx.emitProviderCallCompleted = emit;

    await executeRun('hello', undefined, ctx, new AbortController().signal);

    expect(emit).toHaveBeenCalledTimes(3);
    expect(emit).toHaveBeenNthCalledWith(1, expect.objectContaining({
      round: 1, providerRequestId: 'req_abc123',
    }));
    expect(emit).toHaveBeenNthCalledWith(2, expect.not.objectContaining({
      providerRequestId: expect.anything(),
    }));
    expect(emit).toHaveBeenNthCalledWith(3, expect.not.objectContaining({
      providerRequestId: expect.anything(),
    }));
  });

  it('emits a context update per round, not only at start and end', async () => {
    const updates: IContextWindowState[] = [];
    const { agent } = createFakeConversationAgent(2);
    const ctx = createContext(agent, (state) => updates.push(state));

    await executeRun('hello', undefined, ctx, new AbortController().signal);

    // pre-run (input) + 2 rounds + post-run = at least 4; certainly > 2 (the old behavior).
    expect(updates.length).toBeGreaterThanOrEqual(3);
  });

  it('emitted usedTokens are non-decreasing across the turn', async () => {
    const updates: IContextWindowState[] = [];
    const { agent } = createFakeConversationAgent(3);
    const ctx = createContext(agent, (state) => updates.push(state));

    await executeRun('hello', undefined, ctx, new AbortController().signal);

    for (let i = 1; i < updates.length; i++) {
      expect(updates[i]!.usedTokens).toBeGreaterThanOrEqual(updates[i - 1]!.usedTokens);
    }
  });

  it('only assistant_message_committed triggers a per-round update, not other events', async () => {
    const updates: IContextWindowState[] = [];
    const { agent } = createFakeConversationAgent(2);
    const ctx = createContext(agent, (state) => updates.push(state));

    await executeRun('hello', undefined, ctx, new AbortController().signal);

    // Per round the fake also fires provider_request + history_mutation (2 noise events each).
    // If those triggered emissions, the count would be much higher. Bound it:
    // pre-run(1) + 2 rounds(2) + post-run(1) = 4 expected; allow exactly that.
    expect(updates.length).toBe(4);
  });
});
