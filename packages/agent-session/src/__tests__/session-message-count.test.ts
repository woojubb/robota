import { afterEach, describe, expect, it, vi } from 'vitest';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { Session } from '../session.js';

const sessions: Session[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.shutdown()));
});

function createSession(...replies: string[]): Session {
  const session = new Session({
    hookTypeExecutors: [],
    cwd: '/tmp',
    sessionId: 'counted-session',
    systemMessage: 'Fixture',
    model: 'test-model',
    provider: createScriptedProvider(replies.map((text) => ({ text }))).provider,
    autoCompactThreshold: false,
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
  });
  sessions.push(session);
  return session;
}

describe('Session message count', () => {
  it('counts a resumed conversation as its saved record does, by either restore path', async () => {
    const source = createSession('first reply', 'second reply');
    await source.run('first prompt');
    await source.run('second prompt');
    const saved = source.getConversationSnapshot();
    expect(saved.messages.length).toBeGreaterThan(0);

    const restored = createSession();
    restored.restoreConversation(saved);
    const injected = createSession();
    for (const message of saved.messages) injected.injectRawMessage(message);

    expect(source.getMessageCount()).toBe(saved.messages.length);
    expect(restored.getMessageCount()).toBe(saved.messages.length);
    expect(injected.getMessageCount()).toBe(saved.messages.length);
  });

  it('follows the conversation when it is compacted and when it is cleared', async () => {
    const session = createSession('first reply', 'second reply', 'a summary of both replies');
    await session.run('first prompt');
    await session.run('second prompt');
    const before = session.getMessageCount();

    await session.compact();
    expect(session.getMessageCount()).toBeLessThan(before);
    expect(session.getMessageCount()).toBe(session.getHistory().length);

    session.clearHistory();
    expect(session.getMessageCount()).toBe(0);
  });
});
