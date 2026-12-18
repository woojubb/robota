import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ITurnView } from '../../shared/contract';
import { ApiError } from '../api';
import { createConversation, type ITurnPort } from '../chat/turn';

const turn = (part: Partial<ITurnView> = {}): ITurnView => ({
  id: 'turn-1',
  conversationId: 'talk-1',
  status: 'working',
  steps: [],
  ...part,
});
const offline = () => new ApiError('offline');

/** Each call takes the next prepared answer; an `Error` is thrown. */
function port(answers: Partial<Record<keyof ITurnPort, (ITurnView | Error)[]>>) {
  const next = (name: keyof ITurnPort) =>
    vi.fn(async (..._args: unknown[]) => {
      const answer = answers[name]?.shift();
      if (!answer) throw new Error(`Unexpected ${name}`);
      if (answer instanceof Error) throw answer;
      return answer;
    });
  return { say: next('say'), read: next('read'), decide: next('decide') };
}

const sleep = vi.fn(async (_ms: number, signal: AbortSignal) => signal.throwIfAborted());
/** A clock on which every read takes long enough to count as held open. */
let clock = 0;
const now = () => (clock += 5_000);
const start = (from: ReturnType<typeof port>, storageKey?: string) =>
  createConversation(from as unknown as ITurnPort, { sleep, now, storageKey });
const phase = (conversation: ReturnType<typeof start>) => conversation.getState().phase;

beforeEach(() => {
  sleep.mockClear();
  clock = 0;
});

describe('a conversation', () => {
  it('follows an answer through its steps until it settles, then goes on in the same conversation', async () => {
    const search = { kind: 'search', query: 'keys', titles: ['Check-in'] } as const;
    const from = port({
      say: [turn(), turn({ id: 'turn-2', status: 'done', reply: 'Bye' })],
      read: [turn({ steps: [search] }), turn({ status: 'done', steps: [search], reply: 'Hello' })],
    });
    const conversation = start(from);
    const seen: (string | undefined)[] = [];
    conversation.subscribe(() => {
      const last = conversation.getState().exchanges.at(-1)?.turn;
      seen.push(`${last?.status}:${last?.steps.length}`);
    });

    expect(conversation.send('  Hi ')).toBe(true);
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    expect(seen).toEqual(['undefined:undefined', 'working:0', 'working:1', 'done:1']);
    expect(conversation.getState().exchanges[0]).toMatchObject({
      text: 'Hi',
      turn: { reply: 'Hello' },
    });
    expect(from.say.mock.calls[0]?.[0]).toEqual({ text: 'Hi' });

    conversation.send('More');
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    expect(from.say.mock.calls[1]?.[0]).toEqual({ text: 'More', conversationId: 'talk-1' });
  });

  it('sends one message at a time, however often it is asked to', async () => {
    const from = port({ say: [turn()], read: [turn({ status: 'done', reply: 'Hello' })] });
    const conversation = start(from);
    expect(conversation.send('Hi')).toBe(true);
    expect(conversation.send('Hi')).toBe(false);
    expect(conversation.send('   ')).toBe(false);
    conversation.retry();
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    expect(from.say).toHaveBeenCalledTimes(1);
  });

  it('waits for the visitor at a drafted message and goes on after the decision', async () => {
    const draft = { name: 'Dana', contact: 'dana@example.com', note: 'Call me' };
    const from = port({
      say: [turn({ status: 'confirm', draft })],
      decide: [turn({ steps: [{ kind: 'message', sent: true }] })],
      read: [turn({ status: 'done', reply: 'Sent' })],
    });
    const conversation = start(from);
    conversation.send('Please tell the owner');
    await vi.waitFor(() => expect(phase(conversation)).toBe('confirm'));
    expect(from.read).not.toHaveBeenCalled();

    const decision = { approve: true, ...draft, note: 'Call me after six' };
    conversation.decide(decision);
    conversation.decide(decision);
    expect(conversation.getState().deciding).toBe(true);
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    expect(from.decide).toHaveBeenCalledTimes(1);
    expect(from.decide.mock.calls[0]?.slice(0, 2)).toEqual(['turn-1', decision]);
    expect(conversation.getState().exchanges[0]?.turn?.reply).toBe('Sent');
  });

  it('keeps the drafted message when the decision does not arrive', async () => {
    const draft = { name: '', contact: '', note: 'Call me' };
    const from = port({
      say: [turn({ status: 'confirm', draft })],
      decide: [offline(), turn({ status: 'done', reply: 'Sent' })],
    });
    const conversation = start(from);
    conversation.send('Please tell the owner');
    await vi.waitFor(() => expect(phase(conversation)).toBe('confirm'));
    conversation.decide({ approve: true });
    await vi.waitFor(() =>
      expect(conversation.getState()).toMatchObject({
        phase: 'confirm',
        deciding: false,
        decisionFailure: 'offline',
      }),
    );
    conversation.decide({ approve: true });
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
  });

  it('keeps the text of a failed message and sends it again on request', async () => {
    const from = port({
      say: [turn({ status: 'failed', error: 'busy' }), turn({ status: 'done', reply: 'Hello' })],
    });
    const conversation = start(from);
    conversation.send('Hi');
    await vi.waitFor(() =>
      expect(conversation.getState().exchanges).toMatchObject([{ text: 'Hi', failure: 'busy' }]),
    );
    conversation.retry();
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.turn?.reply).toBe('Hello'));
    expect(conversation.getState().exchanges).toHaveLength(1);
    expect(conversation.getState().exchanges[0]?.failure).toBeUndefined();
  });

  it('rides out a lost connection, waiting longer each time', async () => {
    const from = port({
      say: [turn()],
      read: [offline(), offline(), offline(), turn({ status: 'done', reply: 'Hello' })],
    });
    const conversation = start(from);
    conversation.send('Hi');
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1_000, 2_000, 4_000]);
    expect(conversation.getState().exchanges[0]?.turn?.reply).toBe('Hello');
  });

  it('looks for an answer the server still has in hand instead of asking twice', async () => {
    const from = port({
      say: [turn()],
      read: [...Array.from({ length: 7 }, offline), turn({ status: 'done', reply: 'Hello' })],
    });
    const conversation = start(from);
    conversation.send('Hi');
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.failure).toBe('offline'));
    conversation.retry();
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.turn?.reply).toBe('Hello'));
    expect(from.say).toHaveBeenCalledTimes(1);
  });

  it('does not ask in a tight loop when the server answers at once with nothing new', async () => {
    const from = port({ say: [turn()], read: [turn(), turn({ status: 'done', reply: 'Hello' })] });
    const conversation = createConversation(from as unknown as ITurnPort, { sleep, now: () => 0 });
    conversation.send('Hi');
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('stops asking when the page is left and follows the answer again when it is back', async () => {
    let release: (view: ITurnView) => void = () => undefined;
    const from = port({ say: [turn()] });
    from.read.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const conversation = start(from);
    conversation.send('Hi');
    await vi.waitFor(() => expect(from.read).toHaveBeenCalledTimes(1));
    conversation.pause();
    expect((from.read.mock.calls[0]?.[1] as AbortSignal).aborted).toBe(true);
    release(turn({ status: 'done', reply: 'Too late' }));
    await Promise.resolve();
    expect(phase(conversation)).toBe('working');

    conversation.resume();
    await vi.waitFor(() => expect(from.read).toHaveBeenCalledTimes(2));
    release(turn({ status: 'done', reply: 'Hello' }));
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.turn?.reply).toBe('Hello'));
  });

  it('forgets everything when it starts over, also an answer that is still coming', async () => {
    const from = port({ say: [turn(), turn({ conversationId: 'talk-2', status: 'done' })] });
    from.read.mockImplementation(() => new Promise(() => undefined));
    const conversation = start(from);
    conversation.send('Hi');
    await vi.waitFor(() => expect(from.read).toHaveBeenCalled());
    conversation.startOver();
    expect(conversation.getState()).toMatchObject({ exchanges: [], phase: 'idle' });
    expect(conversation.send('New')).toBe(true);
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    expect(from.say.mock.calls[1]?.[0]).toEqual({ text: 'New' });
  });
});
