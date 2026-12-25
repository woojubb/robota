// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CallError } from '@robota-sdk/service-kit/web';

import { createConversation, type ITurnPort } from '../chat/turn';
import { until } from './until';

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
    await until(before, () => expect(before.getState().phase).toBe('idle'));

    const say = vi.fn<ITurnPort['say']>(never);
    const after = createConversation(port({ say }), { storageKey: KEY });
    expect(after.getState().exchanges).toMatchObject([{ text: 'Hi', turn: { reply: 'Hello' } }]);
    after.send('More');
    expect(say.mock.calls[0]?.[0]).toMatchObject({ text: 'More', conversationId: 'talk-1' });
  });

  it('follows an answer that was still open', async () => {
    const before = createConversation(port({ say: async () => ({ ...done, status: 'working' }) }), {
      storageKey: KEY,
    });
    before.send('Hi');
    await until(before, () => expect(before.getState().exchanges[0]?.turn).toBeDefined());
    before.pause();

    const after = createConversation(port({ read: async () => done }), { storageKey: KEY });
    after.resume();
    await until(after, () => expect(after.getState().exchanges[0]?.turn?.reply).toBe('Hello'));
  });

  it('picks up a message that was on its way when the page was left, as the same turn', async () => {
    const said = vi.fn<ITurnPort['say']>(never);
    createConversation(port({ say: said }), { storageKey: KEY }).send('Hi');
    const again = vi.fn<ITurnPort['say']>(async () => done);
    const after = createConversation(port({ say: again }), { storageKey: KEY });
    after.resume();
    await until(after, () => expect(after.getState().exchanges[0]?.turn?.reply).toBe('Hello'));
    expect(after.getState().exchanges).toHaveLength(1);
    expect(again.mock.calls[0]?.[0]).toEqual(said.mock.calls[0]?.[0]);
  });

  it('tries a refused message again as the same turn, also after a reload', async () => {
    const refused = vi.fn<ITurnPort['say']>(() => Promise.reject(new CallError('rate_limited')));
    const before = createConversation(port({ say: refused }), { storageKey: KEY });
    before.send('Hi');
    await until(before, () => expect(before.getState().exchanges[0]?.failure).toBe('rate_limited'));
    const again = vi.fn<ITurnPort['say']>(async () => done);
    const after = createConversation(port({ say: again }), { storageKey: KEY });
    after.resume();
    expect(again).not.toHaveBeenCalled();
    after.retry();
    expect(again.mock.calls[0]?.[0]).toEqual(refused.mock.calls[0]?.[0]);
  });

  it('still knows after a reload that a message was lost, and which one waits for it', async () => {
    const offline = new CallError('offline');
    const lost = vi.fn<ITurnPort['say']>(() => Promise.reject(offline));
    const sleep = async () => undefined;
    const before = createConversation(port({ say: lost }), { storageKey: KEY, sleep });
    before.send('First');
    await until(before, () => expect(before.getState().phase).toBe('idle'));

    // Reloaded between the two messages.
    const between = createConversation(port({ say: lost }), { storageKey: KEY, sleep });
    between.resume();
    between.send('Second');
    expect(between.getState().exchanges[1]?.waiting).toBe(true);
    await until(between, () => expect(between.getState().phase).toBe('idle'));

    // And again while the second waits.
    const say = vi.fn<ITurnPort['say']>(async () => done);
    const after = createConversation(port({ say }), { storageKey: KEY, sleep });
    after.resume();
    expect(after.getState()).toMatchObject({
      current: { text: 'First', failure: 'offline' },
      exchanges: [{}, { text: 'Second', waiting: true }],
    });
    expect(say).not.toHaveBeenCalled();
    after.retry();
    await until(after, () => expect(after.getState().exchanges[1]?.turn?.reply).toBe('Hello'));
    expect(say.mock.calls[0]?.[0]).toEqual(lost.mock.calls[0]?.[0]);
    expect(say.mock.calls.map(([body]) => body.text)).toEqual(['First', 'Second']);
  });

  it('keeps what was changed in a drafted message, and asks at once whether it can still go', async () => {
    const draft = { name: 'Dana', contact: 'dana@example.com', note: 'Call me' };
    const open = { ...done, status: 'confirm' as const, reply: undefined, draft };
    const before = createConversation(port({ say: async () => open }), { storageKey: KEY });
    before.send('Hi');
    await until(before, () => expect(before.getState().phase).toBe('confirm'));
    before.edit({ ...draft, note: 'Call me after six' });

    const read = vi.fn<ITurnPort['read']>(never);
    const after = createConversation(port({ read }), { storageKey: KEY });
    expect(after.getState().exchanges[0]?.written?.note).toBe('Call me after six');
    after.resume();
    expect(read).toHaveBeenCalledTimes(1);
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
