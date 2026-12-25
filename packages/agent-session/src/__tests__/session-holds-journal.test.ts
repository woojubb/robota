import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createScriptedManagedProvider,
  createScriptedProvider,
  managedFinalReply,
} from '@robota-sdk/agent-core/testing';

import { Session } from '../session.js';
import { SessionBusyError } from '../turn-claim.js';
import { inMemorySessionJournal } from './in-memory-session-journal.js';
import type { ISessionCommonOptions } from '../session-types.js';

const sessions: Session[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.shutdown()));
});

const common: ISessionCommonOptions = {
  cwd: '/tmp',
  sessionId: 'holds-journal',
  model: 'fixture-model',
  systemMessage: 'Fixture',
  autoCompactThreshold: false,
  hookTypeExecutors: [],
  tools: [],
  terminal: {
    write: vi.fn(),
    writeLine: vi.fn(),
    writeMarkdown: vi.fn(),
    writeError: vi.fn(),
    prompt: vi.fn(async () => ''),
    select: vi.fn(async () => 0),
    spinner: vi.fn(() => ({ stop: vi.fn(), update: vi.fn() })),
  },
};

const user = {
  id: 'u1',
  role: 'user' as const,
  content: 'hi',
  state: 'complete' as const,
  timestamp: new Date(0),
};

/** A managed Session whose journal already names a saved restart position. */
function managedWithPosition(onRun = async () => managedFinalReply('final-a', 'a')) {
  const journal = inMemorySessionJournal();
  journal.restartPosition.advanceIfNone('exec_saved', () => undefined);
  const assertWriter = vi.fn();
  const { provider } = createScriptedManagedProvider([onRun], { name: 'managed-fixture' });
  const session = new Session({ ...common, provider, executionJournal: { journal, assertWriter } });
  sessions.push(session);
  return { session, journal, assertWriter };
}

describe('the Session holds its journal', () => {
  it('seals a completed managed turn so nothing is left unresolved', async () => {
    const f = managedWithPosition();
    await expect(f.session.run('go')).resolves.toBe('a');
    expect(await f.journal.unresolved()).toEqual([]);
  });

  it('refuses a per-turn journal for a managed provider', async () => {
    const f = managedWithPosition();
    await expect(
      f.session.runRecoverable('go', { executionJournal: inMemorySessionJournal() }),
    ).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_REQUIRED' });
  });

  it('retires the stored position on clear and on a clear-and-reinject, and keeps it on restore', () => {
    const cleared = managedWithPosition();
    cleared.session.clearHistory();
    expect(cleared.journal.restartPosition.current()).toBeUndefined();

    const redacted = managedWithPosition();
    redacted.session.injectRawMessage(user);
    redacted.session.clearHistory();
    redacted.session.injectRawMessage(user);
    expect(redacted.journal.restartPosition.current()).toBeUndefined();

    const restored = managedWithPosition();
    restored.session.restoreConversation({
      id: 'holds-journal',
      cwd: '/tmp',
      messages: [user],
    });
    expect(restored.journal.restartPosition.current()).toBe('exec_saved');
  });

  it('retires the position when the workspace is rewound, and refuses during a turn', async () => {
    const f = managedWithPosition();
    f.session.endManagedContinuation('workspace-rewound');
    expect(f.journal.restartPosition.current()).toBeUndefined();

    let release!: () => void;
    const hung = new Promise<void>((resolve) => (release = resolve));
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => (enter = resolve));
    const busy = managedWithPosition(async () => {
      enter();
      await hung;
      return managedFinalReply('final-b', 'b');
    });
    const turn = busy.session.run('go');
    await entered;
    expect(busy.session.isRunning()).toBe(true);
    // The turn's own start retired the saved position; name one again to prove the guard.
    expect(busy.journal.restartPosition.current()).toBeUndefined();
    busy.journal.restartPosition.advanceIfNone('exec_again', () => undefined);
    try {
      expect(() => busy.session.endManagedContinuation('workspace-rewound')).toThrow(
        SessionBusyError,
      );
    } finally {
      release();
    }
    await turn;
  });

  it('retires a saved position when a model-step Session starts a turn', async () => {
    const journal = inMemorySessionJournal();
    journal.restartPosition.advanceIfNone('exec_saved', () => undefined);
    const session = new Session({
      ...common,
      provider: createScriptedProvider([{ text: 'ok' }]).provider,
      executionJournal: { journal, assertWriter: () => undefined },
    });
    sessions.push(session);
    await session.run('go');
    expect(journal.restartPosition.current()).toBeUndefined();
  });
});
