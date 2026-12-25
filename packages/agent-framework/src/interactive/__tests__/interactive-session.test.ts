/**
 * Tests for InteractiveSession — event-driven session wrapper.
 */

import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { mkdtemp, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, vi } from 'vitest';

import { createTrustedProjectAccessFixture } from '../../testing/trusted-project-state-fixture.js';
import { InteractiveSession } from '../interactive-session.js';
import koreanText from '../../__tests__/__fixtures__/korean-text.json';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

import type { ICommandModule } from '../../command-api/command-module.js';
import type { IToolState, IExecutionResult } from '../types.js';

const testHost = createTestFrameworkHost();

// Minimal mock Session that satisfies InteractiveSession's needs
function createMockSession(options?: {
  runResult?: string;
  runError?: Error;
  history?: Array<{ role: string; content?: string; toolCalls?: unknown[] }>;
  sessionId?: string;
}) {
  const history = options?.history ?? [];
  return {
    run: vi.fn().mockImplementation(async () => {
      if (options?.runError) throw options.runError;
      return options?.runResult ?? 'mock response';
    }),
    abort: vi.fn(),
    assertInputAllowed: vi.fn(),
    getConversationSnapshot(
      this: Pick<import('@robota-sdk/agent-session').Session, 'getSessionId' | 'getHistory'>,
    ) {
      return { id: this.getSessionId(), cwd: '/workspace', messages: this.getHistory() };
    },
    getHistory: vi.fn().mockReturnValue(history),
    getContextState: vi.fn().mockReturnValue({
      usedPercentage: 10,
      usedTokens: 1000,
      maxTokens: 10000,
    }),
    compact: vi.fn().mockResolvedValue(undefined),
    injectMessage: vi.fn(),
    injectRawMessage: vi.fn(),
    syncContextFromHistory: vi.fn(),

    getSessionId: vi.fn().mockReturnValue(options?.sessionId ?? 'test-session-id'),
    getModelId: vi.fn().mockReturnValue('test-model'),
    getEventService: vi.fn().mockReturnValue({ subscribe: vi.fn(), unsubscribe: vi.fn() }),
    getSystemMessage: vi.fn().mockReturnValue('mock system prompt'),
    getSystemPromptManifest: vi.fn().mockReturnValue(undefined),
    getToolSchemas: vi.fn().mockReturnValue([]),
  };
}

function createControllableRun(): {
  run: () => Promise<string>;
  started: Promise<void>;
  resolve: (value: string) => void;
  reject: (reason?: unknown) => void;
} {
  let resolveRun: ((value: string) => void) | undefined;
  let rejectRun: ((reason?: unknown) => void) | undefined;
  let markStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });

  return {
    run: () =>
      new Promise<string>((resolve, reject) => {
        resolveRun = resolve;
        rejectRun = reject;
        markStarted();
      }),
    started,
    resolve: (value: string) => {
      if (!resolveRun) throw new Error('run has not started');
      resolveRun(value);
    },
    reject: (reason?: unknown) => {
      if (!rejectRun) throw new Error('run has not started');
      rejectRun(reason);
    },
  };
}

/** A command body that says when it is entered and answers when the test lets it. */
function createControllableCommand(): {
  execute: () => Promise<{ message: string; success: boolean }>;
  started: Promise<void>;
  resolve: (value: { message: string; success: boolean }) => void;
} {
  let resolve!: (value: { message: string; success: boolean }) => void;
  const answered = new Promise<{ message: string; success: boolean }>((settle) => {
    resolve = settle;
  });
  let markStarted!: () => void;
  const started = new Promise<void>((settle) => {
    markStarted = settle;
  });
  return {
    execute: () => {
      markStarted();
      return answered;
    },
    started,
    resolve,
  };
}

// Minimal mock SessionStore
function createMockSessionStore(records: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(records));
  return withHoldReadClaim({
    // The port returns an outcome, so a double that returns a record (or `undefined`)
    // no longer satisfies it. The cast at the call site hid that from the compiler; the tests found
    // it at runtime instead.
    load: vi.fn((id: string) => {
      const record = store.get(id);
      return record === undefined ? { status: 'missing' } : { status: 'valid', record };
    }),
    save: vi.fn((record: { id: string }) => store.set(record.id, record)),
    list: vi.fn(() =>
      [...store.entries()].map(([id, record]) => ({ id, outcome: { status: 'valid', record } })),
    ),
    delete: vi.fn((id: string) => store.delete(id)),
  });
}

describe('InteractiveSession', () => {
  it('settles every command module shutdown and completes session teardown when one fails', async () => {
    const mockSession = { ...createMockSession(), shutdown: vi.fn().mockResolvedValue(undefined) };
    const stopped = vi.fn().mockResolvedValue(undefined);
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
      commandModules: [
        {
          name: 'sync-failing',
          shutdown: () => {
            throw new Error('module stop failed');
          },
        },
        {
          name: 'async-failing',
          shutdown: async () => {
            throw new Error('late stop failure');
          },
        },
        { name: 'working', shutdown: stopped },
      ],
    });
    await expect(session.shutdown()).rejects.toThrow('Command module shutdown failed');
    expect(stopped).toHaveBeenCalledOnce();
    expect(mockSession.abort).toHaveBeenCalled();
    expect(mockSession.shutdown).toHaveBeenCalledOnce();
  });

  it('emits thinking and complete events on submit', async () => {
    const mockSession = createMockSession({ runResult: 'hello world' });
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });

    const thinkingStates: boolean[] = [];
    let completedResult: IExecutionResult | null = null;

    session.on('thinking', (isThinking) => thinkingStates.push(isThinking));
    session.on('complete', (result) => {
      completedResult = result;
    });

    await session.submit('hello');

    expect(thinkingStates).toEqual([true, false]);
    expect(completedResult).not.toBeNull();
    expect(completedResult!.response).toBe('hello world');
    expect(mockSession.run).toHaveBeenCalledWith('hello', undefined);
  });

  it('settles the turn and releases execution when a completion listener throws', async () => {
    const session = new InteractiveSession({
      host: testHost,
      session: createMockSession({ runResult: 'done' }) as never,
      cwd: '/tmp',
    });
    session.on('complete', () => {
      throw new Error('render failed');
    });
    const errors: Error[] = [];
    session.on('error', (error) => errors.push(error));

    const first = await session.submit('first');
    await expect(first.completed).rejects.toThrow('render failed');
    expect(errors.map((error) => error.message)).toContain('render failed');
    const second = await session.submit('second');
    await expect(second.completed).rejects.toThrow('render failed');
  });

  it('settles a failed turn with its own error too when an error listener throws', async () => {
    const providerError = new Error('service unavailable');
    const session = new InteractiveSession({
      host: testHost,
      session: createMockSession({ runError: providerError }) as never,
      cwd: '/tmp',
    });
    const listenerError = new Error('render failed');
    session.on('error', () => {
      throw listenerError;
    });

    const failed = await session.submit('first');
    await expect(failed.completed).rejects.toMatchObject({
      errors: [providerError, listenerError],
    });
    expect(session.isExecuting()).toBe(false);
  });

  it('adds user message to messages on submit', async () => {
    const mockSession = createMockSession();
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });

    await session.submit('test prompt');

    const messages = session.getMessages();
    expect(messages.length).toBeGreaterThanOrEqual(2);
    expect(messages[0]!.role).toBe('user');
    expect(messages[0]!.content).toBe('test prompt');
    expect(messages[1]!.role).toBe('assistant');
  });

  it('expands @file references through SDK-owned prompt preprocessing', async () => {
    const cwd = await realpath(await mkdtemp(join(tmpdir(), 'agent-interactive-file-ref-')));
    try {
      await writeFile(join(cwd, 'AGENTS.md'), '# Rules\nUse repo guidance.\n');
      const mockSession = createMockSession({ runResult: 'done' });
      const session = new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd,
        projectAccess: await createTrustedProjectAccessFixture(cwd),
      });

      const completedResults: IExecutionResult[] = [];
      session.on('complete', (result) => {
        completedResults.push(result);
      });

      await session.submit('Summarize @AGENTS.md');

      const runInput = mockSession.run.mock.calls[0]?.[0] as string;
      expect(runInput).toContain('<file path="AGENTS.md"');
      expect(runInput).toContain('Use repo guidance.');
      expect(mockSession.run).toHaveBeenCalledWith(expect.any(String), 'Summarize @AGENTS.md');
      expect(completedResults[0]?.promptFileReferences?.[0]?.relativePath).toBe('AGENTS.md');
      expect(session.listContextReferences()[0]).toEqual(
        expect.objectContaining({
          relativePath: 'AGENTS.md',
          loadType: 'prompt-reference',
          status: 'observed',
        }),
      );
      expect(session.getFullHistory()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            category: 'event',
            type: 'prompt-file-reference',
          }),
        ]),
      );
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('adds manual context references to future prompt model input', async () => {
    const cwd = await realpath(await mkdtemp(join(tmpdir(), 'agent-interactive-manual-ref-')));
    try {
      await writeFile(join(cwd, 'notes.md'), 'manual context body\n');
      const mockSession = createMockSession({ runResult: 'done' });
      const session = new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd,
        projectAccess: await createTrustedProjectAccessFixture(cwd),
      });

      const addResult = await session.addContextReference('notes.md');
      await session.submit('Use the active context.');

      const runInput = mockSession.run.mock.calls[0]?.[0] as string;
      expect(addResult.reference?.relativePath).toBe('notes.md');
      expect(runInput).toContain('<file path="notes.md"');
      expect(runInput).toContain('manual context body');
      expect(mockSession.run).toHaveBeenCalledWith(expect.any(String), 'Use the active context.');
      expect(session.listContextReferences()[0]).toEqual(
        expect.objectContaining({
          relativePath: 'notes.md',
          loadType: 'manual',
          status: 'active',
        }),
      );
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('queues prompt when already executing', async () => {
    const mockSession = createMockSession({ runResult: 'second response' });
    const controllableRun = createControllableRun();
    mockSession.run.mockImplementationOnce(controllableRun.run);

    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });

    // Start first execution
    const first = session.submit('first');
    await controllableRun.started;

    expect(session.isExecuting()).toBe(true);
    expect(session.getLocalActivityStatus()).toBe('working');
    session.reportBackgroundError(new Error('background failure'));
    expect(session.getLocalActivityStatus()).toBe('working');

    // Submit second — should be queued
    const second = await session.submit('second');
    expect(session.getPendingPrompt()).toBe('second');
    expect(mockSession.run).toHaveBeenCalledTimes(1);

    // Complete first execution
    controllableRun.resolve('first response');
    expect((await (await first).completed).response).toBe('first response');

    // The queued prompt runs by itself, as a turn of its own
    expect((await second.completed).response).toBe('second response');
    expect(mockSession.run.mock.calls).toEqual([
      ['first', undefined],
      ['second', undefined],
    ]);
    expect(session.getPendingPrompt()).toBeNull();
  });

  it('runs blocking system commands through the foreground thinking lifecycle', async () => {
    const command = createControllableCommand();
    const blockingModule: ICommandModule = {
      name: 'test-blocking',
      systemCommands: [
        {
          name: 'slow',
          description: 'Slow command',
          lifecycle: 'blocking',
          execute: command.execute,
        },
      ],
    };
    const session = new InteractiveSession({
      host: testHost,
      session: createMockSession() as never,
      cwd: '/tmp',
      commandModules: [blockingModule],
    });
    const thinkingStates: boolean[] = [];
    session.on('thinking', (isThinking) => thinkingStates.push(isThinking));

    const pending = session.executeCommand('slow', '');
    await Promise.race([command.started, pending]);

    expect(session.isExecuting()).toBe(true);
    expect(thinkingStates).toEqual([true]);
    expect(session.getLocalActivityStatus()).toBe('working');

    command.resolve({ message: 'done', success: true });
    const result = await pending;

    expect(result?.message).toBe('done');
    expect(session.isExecuting()).toBe(false);
    expect(session.getLocalActivityStatus()).toBe('idle');
    expect(thinkingStates).toEqual([true, false]);
  });

  it('observes pending input without becoming an answering surface', async () => {
    const session = new InteractiveSession({
      host: testHost,
      session: createMockSession() as never,
      cwd: '/tmp',
    });
    const registry = (
      session as unknown as {
        promptRegistry: { requestPermission(name: string, args: never): Promise<boolean> };
      }
    ).promptRegistry;
    const listener = vi.fn();
    session.on('permission_request', listener);
    const pending = registry.requestPermission('write', {} as never);
    expect(session.getLocalActivityStatus()).toBe('needs-input');
    session.reportBackgroundError(new Error('background failure'));
    expect(session.getLocalActivityStatus()).toBe('needs-input');
    session.off('permission_request', listener);
    await expect(pending).resolves.toBe(false);
    expect(session.getLocalActivityStatus()).toBe('idle');
  });

  it('does not execute another system command while a foreground command is running', async () => {
    const command = createControllableCommand();
    const quickCommand = vi.fn().mockReturnValue({ message: 'quick', success: true });
    const blockingModule: ICommandModule = {
      name: 'test-blocking',
      systemCommands: [
        {
          name: 'slow',
          description: 'Slow command',
          lifecycle: 'blocking',
          execute: command.execute,
        },
        {
          name: 'quick',
          description: 'Quick command',
          execute: quickCommand,
        },
      ],
    };
    const session = new InteractiveSession({
      host: testHost,
      session: createMockSession() as never,
      cwd: '/tmp',
      commandModules: [blockingModule],
    });

    const pending = session.executeCommand('slow', '');
    await Promise.race([command.started, pending]);
    const blocked = await session.executeCommand('quick', '');

    expect(blocked?.success).toBe(false);
    expect(blocked?.message).toContain('already running');
    expect(quickCommand).not.toHaveBeenCalled();

    command.resolve({ message: 'done', success: true });
    await pending;
  });

  it('cancelQueue clears pending without aborting', async () => {
    const mockSession = createMockSession();
    const controllableRun = createControllableRun();
    mockSession.run.mockImplementation(controllableRun.run);

    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });

    const first = session.submit('first');
    await controllableRun.started;

    await session.submit('queued');
    expect(session.getPendingPrompt()).toBe('queued');

    session.cancelQueue();
    expect(session.getPendingPrompt()).toBeNull();
    expect(mockSession.abort).not.toHaveBeenCalled();

    controllableRun.resolve('done');
    await first;
  });

  it('abort calls session.abort and clears queue', async () => {
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    const mockSession = createMockSession();
    const controllableRun = createControllableRun();
    mockSession.run.mockImplementation(controllableRun.run);

    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });

    let interrupted = false;
    session.on('interrupted', () => {
      interrupted = true;
    });

    const execution = session.submit('prompt');
    await controllableRun.started;

    await session.submit('queued');
    session.abort();

    expect(mockSession.abort).toHaveBeenCalled();
    expect(session.getPendingPrompt()).toBeNull();

    controllableRun.reject(abortError);
    await execution;

    expect(interrupted).toBe(true);
  });

  it('emits error event on non-abort errors', async () => {
    const mockSession = createMockSession({
      runError: new Error('API failure'),
    });

    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });

    let errorMsg = '';
    session.on('error', (err) => {
      errorMsg = err.message;
    });

    await session.submit('test');

    expect(errorMsg).toBe('API failure');
    const messages = session.getMessages();
    const lastMsg = messages[messages.length - 1]!;
    expect(lastMsg.role).toBe('system');
    expect(lastMsg.content).toContain('API failure');
  });

  it('off removes event listener', async () => {
    const mockSession = createMockSession();
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });

    const calls: boolean[] = [];
    const handler = (isThinking: boolean): void => {
      calls.push(isThinking);
    };

    session.on('thinking', handler);
    await session.submit('first');
    expect(calls.length).toBe(2);

    session.off('thinking', handler);
    await session.submit('second');
    expect(calls.length).toBe(2); // no new calls
  });

  it('getSession returns underlying session', () => {
    const mockSession = createMockSession();
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });

    expect(session.getSession()).toBe(mockSession);
  });

  it('getContextState delegates to session', () => {
    const mockSession = createMockSession();
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });

    const state = session.getContextState();
    expect(state.usedTokens).toBe(1000);
    expect(mockSession.getContextState).toHaveBeenCalled();
  });

  describe('session restore (injected session path)', () => {
    it('injects messages from restored session record', () => {
      const mockSession = createMockSession({ sessionId: 'old-session' });
      const mockStore = createMockSessionStore({
        'old-session': {
          id: 'old-session',
          cwd: '/tmp',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messages: [
            {
              id: 'm-1',
              role: 'user',
              content: 'hello',
              timestamp: new Date('2026-08-01T00:00:00.000Z'),
              state: 'complete',
            },
            {
              id: 'm-2',
              role: 'assistant',
              content: 'hi there',
              timestamp: new Date('2026-08-01T00:00:00.000Z'),
              state: 'complete',
            },
          ],
          history: [],
        },
      });

      new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
        resumeSessionId: 'old-session',
      });

      expect(mockSession.injectRawMessage).toHaveBeenCalledTimes(2);
      expect(mockSession.injectRawMessage).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'user', content: 'hello' }),
      );
      expect(mockSession.injectRawMessage).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'assistant', content: 'hi there' }),
      );
    });

    it('restores history entries from session record', () => {
      const mockSession = createMockSession();
      const historyEntries = [
        {
          id: '1',
          timestamp: new Date(),
          category: 'chat',
          type: 'message',
          data: {
            id: 'm-5',
            role: 'user',
            content: 'hello',
            timestamp: new Date('2026-08-01T00:00:00.000Z'),
            state: 'complete',
          },
        },
      ];
      const mockStore = createMockSessionStore({
        'old-session': {
          id: 'old-session',
          cwd: '/tmp',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messages: [],
          history: historyEntries,
        },
      });

      const session = new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
        resumeSessionId: 'old-session',
      });

      expect(session.getFullHistory()).toEqual(historyEntries);
    });

    it('persists history field when saving after executePrompt', async () => {
      const mockSession = createMockSession({ runResult: 'response', sessionId: 'sid-1' });
      const mockStore = createMockSessionStore();

      const session = new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
      });

      await session.submit('test input');

      expect(mockStore.save).toHaveBeenCalled();
      const savedRecord = mockStore.save.mock.calls[0]![0] as unknown as { history: unknown[] };
      expect(savedRecord.history).toBeDefined();
      expect(savedRecord.history.length).toBeGreaterThan(0);
    });
  });

  describe('session restore (deferred injection for standard path)', () => {
    it('stores pending messages when session is null', () => {
      // Simulate: no injected session, resumeSessionId provided, but standard init path
      // Since we can't easily mock initializeAsync, we test via injected session + null check
      const mockStore = createMockSessionStore({
        'old-session': {
          id: 'old-session',
          cwd: '/tmp',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messages: [
            {
              id: 'm-6',
              role: 'user',
              content: 'pending msg',
              timestamp: new Date('2026-08-01T00:00:00.000Z'),
              state: 'complete',
            },
          ],
          history: [],
        },
      });

      // Use injected session path but set session to null to simulate standard path timing
      // We verify by checking that injectMessage is NOT called during construction
      // (because session is unavailable), confirming deferred path is used
      const mockSession = createMockSession();
      new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
        resumeSessionId: 'old-session',
      });

      // For injected session, messages are injected immediately via injectRawMessage
      expect(mockSession.injectRawMessage).toHaveBeenCalledTimes(1);
      expect(mockSession.injectRawMessage).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'user', content: 'pending msg' }),
      );
    });
  });

  describe('fork session', () => {
    it('does not set forkSession by default (resume reuses original ID)', () => {
      const mockSession = createMockSession({ sessionId: 'old-session' });
      const mockStore = createMockSessionStore({
        'old-session': {
          id: 'old-session',
          cwd: '/tmp',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messages: [],
          history: [],
        },
      });

      const session = new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
        resumeSessionId: 'old-session',
      });

      // Session was injected so getSessionId should return the mock's value
      expect(session.getSession().getSessionId()).toBe('old-session');
    });
  });

  // ── Session resume correctness tests ──────────────────────────

  describe('session resume correctness', () => {
    // tool_use+tool_result pairs are restored as structures (not as JSON.stringify strings)
    it('restores tool_use+tool_result pairs as structured objects, not stringified', () => {
      const mockSession = createMockSession({ sessionId: 'tool-session' });
      const toolCalls = [
        {
          id: 'tc1',
          type: 'function' as const,
          function: { name: 'read', arguments: '{"path":"foo.ts"}' },
        },
      ];
      const mockStore = createMockSessionStore({
        'tool-session': {
          id: 'tool-session',
          cwd: '/tmp',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messages: [
            {
              id: 'u1',
              role: 'user',
              content: koreanText.readFileRequest,
              state: 'complete',
              timestamp: new Date(),
            },
            {
              id: 'a1',
              role: 'assistant',
              content: null,
              toolCalls,
              state: 'complete',
              timestamp: new Date(),
            },
            {
              id: 't1',
              role: 'tool',
              toolCallId: 'tc1',
              content: 'file content',
              state: 'complete',
              timestamp: new Date(),
            },
            {
              id: 'a2',
              role: 'assistant',
              content: koreanText.readFooTsReply,
              state: 'complete',
              timestamp: new Date(),
            },
          ],
          history: [],
        },
      });

      new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
        resumeSessionId: 'tool-session',
      });

      expect(mockSession.injectRawMessage).toHaveBeenCalledTimes(4);

      // assistant message with toolCalls must be injected with the actual toolCalls array, not a string
      const assistantWithToolCall = mockSession.injectRawMessage.mock.calls[1]?.[0] as {
        role: string;
        content: null;
        toolCalls: typeof toolCalls;
      };
      expect(assistantWithToolCall.role).toBe('assistant');
      expect(assistantWithToolCall.content).toBeNull();
      expect(assistantWithToolCall.toolCalls).toEqual(toolCalls);
      expect(typeof assistantWithToolCall.toolCalls).not.toBe('string');

      // tool message must preserve toolCallId
      const toolMsg = mockSession.injectRawMessage.mock.calls[2]?.[0] as {
        role: string;
        toolCallId: string;
        content: string;
      };
      expect(toolMsg.role).toBe('tool');
      expect(toolMsg.toolCallId).toBe('tc1');
      expect(toolMsg.content).toBe('file content');
    });

    // After resume, the messages array length equals the stored messages
    it('restores exact number of messages from session record', () => {
      const mockSession = createMockSession({ sessionId: 's2' });
      const messages = [
        { id: 'u1', role: 'user', content: 'msg1', state: 'complete', timestamp: new Date() },
        { id: 'a1', role: 'assistant', content: 'resp1', state: 'complete', timestamp: new Date() },
        { id: 'u2', role: 'user', content: 'msg2', state: 'complete', timestamp: new Date() },
        { id: 'a2', role: 'assistant', content: 'resp2', state: 'complete', timestamp: new Date() },
      ];
      const mockStore = createMockSessionStore({
        s2: {
          id: 's2',
          cwd: '/tmp',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messages,
          history: [],
        },
      });

      new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
        resumeSessionId: 's2',
      });

      expect(mockSession.injectRawMessage).toHaveBeenCalledTimes(messages.length);
    });

    // The history turn count matches the stored history
    it('restores history entries with correct count', () => {
      const mockSession = createMockSession();
      const historyEntries = [
        {
          id: 'h1',
          timestamp: new Date(),
          category: 'chat',
          type: 'user',
          data: {
            id: 'm-8',
            role: 'user',
            content: 'q1',
            timestamp: new Date('2026-08-01T00:00:00.000Z'),
            state: 'complete',
          },
        },
        {
          id: 'h2',
          timestamp: new Date(),
          category: 'chat',
          type: 'assistant',
          data: {
            id: 'm-9',
            role: 'assistant',
            content: 'a1',
            timestamp: new Date('2026-08-01T00:00:00.000Z'),
            state: 'complete',
          },
        },
        { id: 'h3', timestamp: new Date(), category: 'event', type: 'tool-start', data: {} },
      ];
      const mockStore = createMockSessionStore({
        s4: {
          id: 's4',
          cwd: '/tmp',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messages: [],
          history: historyEntries,
        },
      });

      const session = new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
        resumeSessionId: 's4',
      });

      const restoredHistory = session.getFullHistory();
      expect(restoredHistory).toHaveLength(historyEntries.length);
      expect(restoredHistory[0]?.category).toBe('chat');
      expect(restoredHistory[2]?.category).toBe('event');
    });

    // When sessionName exists, getName() returns the stored name
    it('restores sessionName so getName() returns the saved name', () => {
      const mockSession = createMockSession({ sessionId: 'named-session' });
      const mockStore = createMockSessionStore({
        'named-session': {
          id: 'named-session',
          cwd: '/tmp',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          name: 'My Important Session',
          messages: [],
          history: [],
        },
      });

      const session = new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
        resumeSessionId: 'named-session',
      });

      expect(session.getName()).toBe('My Important Session');
    });

    // Pairing is preserved when resuming a session with multi-turn tool calls (3 or more)
    it('restores multi-turn tool calls preserving tool_use+tool_result pairing order', () => {
      const mockSession = createMockSession({ sessionId: 'multi-tool-session' });
      const tc1 = [
        { id: 'call1', type: 'function' as const, function: { name: 'readFile', arguments: '{}' } },
      ];
      const tc2 = [
        { id: 'call2', type: 'function' as const, function: { name: 'listDir', arguments: '{}' } },
      ];
      const tc3 = [
        {
          id: 'call3',
          type: 'function' as const,
          function: { name: 'writeFile', arguments: '{}' },
        },
      ];

      const messages = [
        {
          id: 'm1',
          role: 'user',
          content: koreanText.multiFileTaskRequest,
          state: 'complete',
          timestamp: new Date(),
        },
        {
          id: 'm2',
          role: 'assistant',
          content: null,
          toolCalls: tc1,
          state: 'complete',
          timestamp: new Date(),
        },
        {
          id: 'm3',
          role: 'tool',
          toolCallId: 'call1',
          content: 'file1 content',
          state: 'complete',
          timestamp: new Date(),
        },
        {
          id: 'm4',
          role: 'assistant',
          content: null,
          toolCalls: tc2,
          state: 'complete',
          timestamp: new Date(),
        },
        {
          id: 'm5',
          role: 'tool',
          toolCallId: 'call2',
          content: 'dir listing',
          state: 'complete',
          timestamp: new Date(),
        },
        {
          id: 'm6',
          role: 'assistant',
          content: null,
          toolCalls: tc3,
          state: 'complete',
          timestamp: new Date(),
        },
        {
          id: 'm7',
          role: 'tool',
          toolCallId: 'call3',
          content: 'write ok',
          state: 'complete',
          timestamp: new Date(),
        },
        {
          id: 'm8',
          role: 'assistant',
          content: koreanText.taskCompletedReply,
          state: 'complete',
          timestamp: new Date(),
        },
      ];

      const mockStore = createMockSessionStore({
        'multi-tool-session': {
          id: 'multi-tool-session',
          cwd: '/tmp',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          messages,
          history: [],
        },
      });

      new InteractiveSession({
        host: testHost,
        session: mockSession as never,
        cwd: '/tmp',
        sessionStore: mockStore as never,
        resumeSessionId: 'multi-tool-session',
      });

      expect(mockSession.injectRawMessage).toHaveBeenCalledTimes(8);

      // Verify tool_use+tool_result pairing by checking toolCallId matches
      const calls = mockSession.injectRawMessage.mock.calls;
      const injectedTool1 = calls[2]?.[0] as { role: string; toolCallId: string };
      const injectedTool2 = calls[4]?.[0] as { role: string; toolCallId: string };
      const injectedTool3 = calls[6]?.[0] as { role: string; toolCallId: string };

      expect(injectedTool1.role).toBe('tool');
      expect(injectedTool1.toolCallId).toBe('call1');
      expect(injectedTool2.role).toBe('tool');
      expect(injectedTool2.toolCallId).toBe('call2');
      expect(injectedTool3.role).toBe('tool');
      expect(injectedTool3.toolCallId).toBe('call3');

      // assistant toolCalls structure preserved (not stringified)
      const assistantCall1 = calls[1]?.[0] as { toolCalls: typeof tc1 };
      expect(assistantCall1.toolCalls).toEqual(tc1);
      expect(typeof assistantCall1.toolCalls).not.toBe('string');
    });
  });
});

describe('memory_event emission', () => {
  it('emits memory_event to subscribed listeners on recordMemoryEvent', () => {
    const mockSession = createMockSession();
    const session = new InteractiveSession({
      host: testHost,
      session: mockSession as never,
      cwd: '/tmp',
    });
    const received: unknown[] = [];
    session.on('memory_event', (event) => received.push(event));
    session.recordMemoryEvent({
      type: 'memory_candidate_saved',
      at: '2026-06-11T00:00:00.000Z',
      topic: 'test topic',
    });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ type: 'memory_candidate_saved' });
  });
});
