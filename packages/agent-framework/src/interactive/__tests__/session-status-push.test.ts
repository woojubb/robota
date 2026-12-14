/**
 * One client's `/mode` shows on every client: the session pushes its status when it
 * changes, and only then.
 */

import { describe, expect, it, vi } from 'vitest';
import { Session } from '@robota-sdk/agent-session';
import {
  createScriptedManagedProvider,
  createScriptedProvider,
} from '@robota-sdk/agent-core/testing';
import { executionCapabilities, isManagedRunProvider } from '@robota-sdk/agent-core';

import { InteractiveSession } from '../interactive-session.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

import type { ICommandModule } from '../../commands/index.js';
import type { ISessionStatusSnapshot } from '@robota-sdk/agent-interface/session';

const testHost = createTestFrameworkHost();

function runtimeSession(state: { mode: string; usedTokens: number }): Record<string, unknown> {
  return {
    run: vi.fn().mockResolvedValue('answer'),
    abort: vi.fn(),
    assertInputAllowed: vi.fn(),
    getConversationSnapshot(
      this: Pick<import('@robota-sdk/agent-session').Session, 'getSessionId' | 'getHistory'>,
    ) {
      return { id: this.getSessionId(), cwd: '/workspace', messages: this.getHistory() };
    },
    getHistory: vi.fn().mockReturnValue([]),
    getContextState: () => ({
      maxTokens: 100,
      usedTokens: state.usedTokens,
      usedPercentage: state.usedTokens,
      remainingPercentage: 100 - state.usedTokens,
    }),
    getSessionId: () => 'session_status_push',
    getModelId: () => 'test-model',
    getExecutionCapabilities: () => ({
      modelRequests: true,
      requestOptions: true,
      replyStreaming: true,
      compaction: true,
      reconfiguration: true,
      parkedApprovals: true,
      continuation: 'history',
    }),
    getPermissionMode: () => state.mode,
    getModelEffort: () => 'auto',
    getMessageCount: () => 0,
    getSystemMessage: vi.fn().mockReturnValue('system'),
    getToolSchemas: vi.fn().mockReturnValue([]),
    getEventService: () => ({ subscribe: () => {}, unsubscribe: () => {} }),
    injectMessage: vi.fn(),
  };
}

function commands(state: { mode: string }): ICommandModule {
  return {
    name: 'test-status-commands',
    systemCommands: [
      {
        name: 'mode',
        description: 'Set the mode',
        requiresPermission: false,
        lifecycle: 'inline',
        execute: (_context, args) => {
          state.mode = args;
          return { success: true, message: `mode ${args}` };
        },
      },
      {
        name: 'noop',
        description: 'Change nothing',
        requiresPermission: false,
        lifecycle: 'inline',
        execute: () => ({ success: true, message: 'nothing' }),
      },
    ],
  };
}

function setup(): {
  session: InteractiveSession;
  state: { mode: string; usedTokens: number };
  pushed: ISessionStatusSnapshot[];
} {
  const state = { mode: 'default', usedTokens: 0 };
  const session = new InteractiveSession({
    host: testHost,
    session: runtimeSession(state) as never,
    cwd: '/tmp',
    commandModules: [commands(state)],
  });
  const pushed: ISessionStatusSnapshot[] = [];
  session.on('status_changed', (status) => pushed.push(status));
  return { session, state, pushed };
}

describe('InteractiveSession status push', () => {
  it('pushes the status once when a command changes it', async () => {
    const { session, pushed } = setup();

    await session.executeCommand('mode', 'plan');

    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ sessionId: 'session_status_push', permissionMode: 'plan' });

    await session.executeCommand('mode', 'plan');
    expect(pushed).toHaveLength(1);
  });

  it('pushes nothing when a command changes nothing', async () => {
    const { session, pushed } = setup();

    await session.executeCommand('noop', '');

    expect(pushed).toEqual([]);
  });

  it('does not count context usage as a status change after a turn', async () => {
    const { session, state, pushed } = setup();

    state.usedTokens = 40;
    const handle = await session.submit('Hello');
    await handle.completed;

    expect(pushed).toEqual([]);
  });

  it('pushes after a turn that changed the status', async () => {
    const { session, state, pushed } = setup();

    state.mode = 'acceptEdits';
    const handle = await session.submit('Hello');
    await handle.completed;

    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.permissionMode).toBe('acceptEdits');
  });

  it('pushes the new name after a rename', async () => {
    const { session, pushed } = setup();

    await session.executeCommand('noop', '');
    session.setName('renamed');
    await session.executeCommand('noop', '');

    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.sessionName).toBe('renamed');
  });
});

describe('InteractiveSession status capabilities', () => {
  const terminal = {
    write: () => undefined,
    writeLine: () => undefined,
    writeMarkdown: () => undefined,
    writeError: () => undefined,
    prompt: async () => '',
    select: async () => 0,
    spinner: () => ({ stop: () => undefined, update: () => undefined }),
  };

  function statusOf(provider: ConstructorParameters<typeof Session>[0]['provider']) {
    // Only the status read is exercised, so the journal is never touched.
    const execution = isManagedRunProvider(provider)
      ? { provider, executionJournal: { journal: {} as never, assertWriter: () => undefined } }
      : { provider };
    const session = new Session({
      cwd: '/tmp',
      ...execution,
      model: 'test-model',
      tools: [],
      systemMessage: 'system',
      hookTypeExecutors: [],
      terminal,
    });
    return {
      session,
      status: new InteractiveSession({
        host: testHost,
        session,
        cwd: '/tmp',
        provider,
      } as never).getStatusSnapshot(),
    };
  }

  it('reports what a model-step provider offers', async () => {
    const provider = createScriptedProvider([{ text: 'ok' }]).provider;
    const { session, status } = statusOf(provider);
    expect(status.capabilities).toEqual(executionCapabilities(provider));
    expect(status.capabilities.reconfiguration).toBe(true);
    await session.shutdown();
  });

  it('reports what a managed provider offers', async () => {
    const provider = createScriptedManagedProvider([], { name: 'managed' }).provider;
    const { session, status } = statusOf(provider);
    expect(status.capabilities).toEqual(executionCapabilities(provider));
    expect(status.capabilities).toMatchObject({ modelRequests: false, reconfiguration: false });
    await session.shutdown();
  });
});
