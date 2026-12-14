import { describe, expect, it, vi } from 'vitest';
import { Session } from '../session.js';
import { SessionBusyError } from '../turn-claim.js';
import {
  createScriptedManagedProvider,
  createScriptedProvider,
} from '@robota-sdk/agent-core/testing';
import { FunctionTool } from '@robota-sdk/agent-core';
import type { ISessionOptions } from '../session-types.js';
import { inMemorySessionJournal } from './in-memory-session-journal.js';

const terminal: ISessionOptions['terminal'] = {
  write: vi.fn(),
  writeLine: vi.fn(),
  writeMarkdown: vi.fn(),
  writeError: vi.fn(),
  prompt: vi.fn(async () => ''),
  select: vi.fn(async () => 0),
  spinner: vi.fn(() => ({ stop: vi.fn(), update: vi.fn() })),
};

describe('managed provider session boundary', () => {
  it('refuses to build a managed Session without its journal port, and says why', () => {
    const { provider } = createScriptedManagedProvider([], { name: 'managed-test' });
    const literal = {
      cwd: '/tmp',
      provider,
      model: 'test-model',
      tools: [],
      systemMessage: 'system',
      hookTypeExecutors: [],
      terminal,
    };
    // @ts-expect-error a managed provider without a journal port is not a Session's execution
    const refused: ISessionOptions = literal;
    expect(() => new Session(refused)).toThrow(/journal is the only proof/);
  });

  it('keeps the admitted provider while a turn is in flight', async () => {
    const { provider: managed, runs } = createScriptedManagedProvider([], {
      name: 'managed-test',
    });
    const step = createScriptedProvider([{ text: 'completed' }]);
    const hook = vi.fn(async () => ({
      outcome: 'allow' as const,
      source: 'command' as const,
      stdout: '',
    }));
    let failWrapping = true;
    const options: ISessionOptions = {
      cwd: '/tmp',
      provider: step.provider,
      model: 'test-model',
      tools: [],
      systemMessage: 'system',
      hookTypeExecutors: [{ type: 'command', execute: hook }],
      hooks: { UserPromptSubmit: [{ matcher: '', hooks: [{ type: 'command', command: 'test' }] }] },
      wrapAddedTools: (tools) => {
        if (failWrapping) {
          failWrapping = false;
          throw new Error('temporary tool wrapping failure');
        }
        return tools;
      },
      terminal,
    };
    expect(options.provider.supportsTools()).toBe(true);
    const session = new Session(options);
    try {
      const turn = session.run('hello');
      expect(() => session.swapProvider(managed, 'test-model')).toThrow(SessionBusyError);
      await expect(turn).resolves.toBe('completed');
      expect(hook).toHaveBeenCalledOnce();
      expect(runs).toHaveLength(0);
      expect(session.getExecutionProvider()).toBe(step.provider);
      expect(() => session.swapProvider(managed, 'test-model')).toThrow(/reconfiguration/);
      expect(session.getExecutionProvider()).toBe(step.provider);
      expect(hook).toHaveBeenCalledOnce();
      session.swapProvider(step.provider, 'test-model');
      const tool = new FunctionTool(
        { name: 'added', description: 'test tool', parameters: { type: 'object', properties: {} } },
        async () => 'done',
      );
      await expect(session.addTools([tool])).rejects.toThrow('temporary tool wrapping failure');
      await expect(session.addTools([tool])).resolves.toEqual([]);
      expect((await session.listRuntimeTools()).map((entry) => entry.name)).toContain('added');
    } finally {
      await session.shutdown();
    }
  });

  it('refuses a turn and a helper compaction without invoking the provider or changing history', async () => {
    const { provider, runs } = createScriptedManagedProvider([], { name: 'managed-test' });
    const hook = vi.fn(async () => ({
      outcome: 'allow' as const,
      source: 'command' as const,
      stdout: '',
    }));
    const session = new Session({
      cwd: '/tmp',
      provider,
      executionJournal: { journal: inMemorySessionJournal(), assertWriter: () => undefined },
      model: 'test-model',
      tools: [],
      systemMessage: 'system',
      hookTypeExecutors: [{ type: 'command', execute: hook }],
      hooks: {
        UserPromptSubmit: [{ matcher: '', hooks: [{ type: 'command', command: 'test' }] }],
        PreCompact: [{ matcher: '', hooks: [{ type: 'command', command: 'test' }] }],
      },
      terminal,
    });
    session.injectRawMessage({
      id: 'existing',
      role: 'user',
      content: 'existing context',
      state: 'complete',
      timestamp: new Date(0),
    });
    const before = session.getHistory();
    try {
      expect(session.getExecutionProvider()).toBe(provider);
      await expect(
        session.runRecoverable('hello', { executionJournal: inMemorySessionJournal() }),
      ).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_REQUIRED' });
      await expect(session.compact()).rejects.toMatchObject({
        code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
        capability: 'compaction',
      });
      expect(session.getHistory()).toEqual(before);
      expect(runs).toHaveLength(0);
      expect(hook).not.toHaveBeenCalled();
    } finally {
      await session.shutdown();
    }
  });
});
