// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createConversation, type ITurnPort } from '../chat/turn';

const done = {
  id: 'turn-1',
  conversationId: 'talk-1',
  status: 'done' as const,
  steps: [],
  reply: 'Hello',
};
const never = () => new Promise<never>(() => undefined);
const port = (part: Partial<ITurnPort> = {}): ITurnPort => ({
  say: vi.fn(never),
  read: vi.fn(never),
  decide: vi.fn(never),
  ...part,
});
const KEY = 'talk';

describe('a conversation kept in the browser tab', () => {
  beforeEach(() => sessionStorage.clear());

  it('is there again after a reload, and goes on', async () => {
    const before = createConversation(port({ say: async () => done }), { storageKey: KEY });
    before.send('Hi');
    await vi.waitFor(() => expect(before.getState().phase).toBe('idle'));

    const say = vi.fn<ITurnPort['say']>(never);
    const after = createConversation(port({ say }), { storageKey: KEY });
    expect(after.getState().exchanges).toMatchObject([{ text: 'Hi', turn: { reply: 'Hello' } }]);
    after.send('More');
    expect(say.mock.calls[0]?.[0]).toEqual({ text: 'More', conversationId: 'talk-1' });
  });

  it('follows an answer that was still open', async () => {
    const before = createConversation(port({ say: async () => ({ ...done, status: 'working' }) }), {
      storageKey: KEY,
    });
    before.send('Hi');
    await vi.waitFor(() => expect(before.getState().exchanges[0]?.turn).toBeDefined());
    before.pause();

    const after = createConversation(port({ read: async () => done }), { storageKey: KEY });
    after.resume();
    await vi.waitFor(() => expect(after.getState().exchanges[0]?.turn?.reply).toBe('Hello'));
  });

  it('offers a message again when the page was left before the server answered', () => {
    const before = createConversation(port(), { storageKey: KEY });
    before.send('Hi');
    const after = createConversation(port(), { storageKey: KEY });
    after.resume();
    expect(after.getState().exchanges).toMatchObject([{ text: 'Hi', failure: 'offline' }]);
  });

  it('leaves nothing behind when it starts over, and ignores what it cannot read', () => {
    const before = createConversation(port(), { storageKey: KEY });
    before.send('Hi');
    before.startOver();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    sessionStorage.setItem(KEY, '{"exchanges":');
    expect(createConversation(port(), { storageKey: KEY }).getState().exchanges).toEqual([]);
  });
});
