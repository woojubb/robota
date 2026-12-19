import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CallError } from '@robota-sdk/service-kit/web';

import type { ITurnView } from '../../shared/contract';
import { canRetry, createConversation, randomTurnId, type ITurnPort } from '../chat/turn';

const turn = (part: Partial<ITurnView> = {}): ITurnView => ({
  id: 'turn-1',
  conversationId: 'talk-1',
  status: 'working',
  steps: [],
  ...part,
});
const offline = () => new CallError('offline');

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
/** Names the turns `id-1`, `id-2` and so on, so a test can tell a repeat from a new one. */
const start = (from: ReturnType<typeof port>) => {
  let names = 0;
  const newTurnId = () => `id-${(names += 1)}`;
  return createConversation(from as unknown as ITurnPort, { sleep, now, newTurnId });
};
const bodies = (from: ReturnType<typeof port>) => from.say.mock.calls.map(([body]) => body);
const phase = (conversation: ReturnType<typeof start>) => conversation.getState().phase;

beforeEach(() => {
  sleep.mockClear();
  // The longest of the pauses, which are a little random.
  vi.spyOn(Math, 'random').mockReturnValue(1);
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
    expect(from.say.mock.calls[0]?.[0]).toEqual({ turnId: 'id-1', text: 'Hi' });

    conversation.send('More');
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    expect(from.say.mock.calls[1]?.[0]).toEqual({
      turnId: 'id-2',
      text: 'More',
      conversationId: 'talk-1',
    });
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
    // The first turn ended, so this one is another.
    expect(bodies(from)).toEqual([
      { turnId: 'id-1', text: 'Hi' },
      { turnId: 'id-2', text: 'Hi', conversationId: 'talk-1' },
    ]);
  });

  it('repeats a message whose answer was lost under the same name, by itself and then on request', async () => {
    const from = port({
      say: [offline(), offline(), offline(), offline(), turn({ status: 'done', reply: 'Hello' })],
    });
    const conversation = start(from);
    conversation.send('Hi');
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.failure).toBe('offline'));
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1_000, 2_000, 4_000]);
    expect(from.say).toHaveBeenCalledTimes(4);

    conversation.retry();
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.turn?.reply).toBe('Hello'));
    expect(new Set(bodies(from).map((body) => JSON.stringify(body)))).toEqual(
      new Set([JSON.stringify({ turnId: 'id-1', text: 'Hi' })]),
    );
  });

  it('keeps the name of a lost message when its repeat is refused', async () => {
    const from = port({
      say: [offline(), new CallError('rate_limited'), turn({ status: 'done', reply: 'Hello' })],
    });
    const conversation = start(from);
    conversation.send('Hi');
    // The refusal says nothing about the first try, which may have arrived.
    await vi.waitFor(() =>
      expect(conversation.getState().exchanges[0]?.failure).toBe('rate_limited'),
    );
    conversation.retry();
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.turn?.reply).toBe('Hello'));
    expect(bodies(from)).toEqual(Array(3).fill({ turnId: 'id-1', text: 'Hi' }));
  });

  it('does not waste the visitor’s try on a turn that had failed long ago', async () => {
    const from = port({
      say: [
        new CallError('busy'),
        turn({ status: 'failed', error: 'busy' }),
        turn({ id: 'turn-2', status: 'done', reply: 'Hello' }),
      ],
    });
    const conversation = start(from);
    conversation.send('Hi');
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.failure).toBe('busy'));
    conversation.retry();
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.turn?.reply).toBe('Hello'));
    expect(bodies(from)).toEqual([
      { turnId: 'id-1', text: 'Hi' },
      { turnId: 'id-1', text: 'Hi' },
      { turnId: 'id-2', text: 'Hi', conversationId: 'talk-1' },
    ]);
    expect(conversation.getState().exchanges).toHaveLength(1);
  });

  it('asks nothing again when the repeat finds that the message had reached the owner', async () => {
    const steps = [{ kind: 'message', sent: true } as const];
    const from = port({
      say: [
        ...Array.from({ length: 4 }, offline),
        turn({ status: 'failed', error: 'unavailable', steps }),
      ],
    });
    const conversation = start(from);
    conversation.send('Hi');
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.failure).toBe('offline'));
    conversation.retry();
    await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.turn).toBeDefined());
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    expect(from.say).toHaveBeenCalledTimes(5);
    expect(canRetry(conversation.getState().exchanges[0]!)).toBe(false);
  });

  it('does not repeat by itself what the server refused', async () => {
    const from = port({ say: [new CallError('rate_limited'), turn({ status: 'done' })] });
    const conversation = start(from);
    conversation.send('Hi');
    await vi.waitFor(() =>
      expect(conversation.getState().exchanges[0]?.failure).toBe('rate_limited'),
    );
    expect(from.say).toHaveBeenCalledTimes(1);
  });

  it('never offers a message again that reached the owner, though the answer after it failed', async () => {
    const draft = { name: '', contact: 'dana@example.com', note: 'Call me' };
    const steps = [{ kind: 'message', sent: true } as const];
    const from = port({
      say: [turn({ status: 'confirm', draft })],
      decide: [turn({ steps })],
      read: [turn({ status: 'failed', error: 'unavailable', steps })],
    });
    const conversation = start(from);
    conversation.send('Please tell the owner');
    await vi.waitFor(() => expect(phase(conversation)).toBe('confirm'));
    conversation.decide({ approve: true, ...draft });
    await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
    const [exchange] = conversation.getState().exchanges;
    expect(exchange).toMatchObject({ failure: 'unavailable', turn: { steps } });
    expect(exchange?.ending).toBeUndefined();
    expect(canRetry(exchange!)).toBe(false);
    conversation.retry();
    expect(from.say).toHaveBeenCalledTimes(1);
  });

  describe('writing on after a lost message', () => {
    const lost = Array.from({ length: 4 }, offline);
    const done = (reply: string) => turn({ status: 'done', reply });
    const texts = (from: ReturnType<typeof port>) =>
      from.say.mock.calls.map(([body]) => (body as { text: string }).text);
    /** A conversation whose first message nobody has answered for. */
    const unanswered = async (answers: Parameters<typeof port>[0]) => {
      const from = port({ ...answers, say: [...lost, ...(answers.say ?? [])] });
      const conversation = start(from);
      conversation.send('First');
      await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.failure).toBe('offline'));
      from.say.mockClear();
      const shown = () =>
        conversation.getState().exchanges.map(({ text, turn: at, failure, waiting }) => ({
          text,
          reply: at?.reply,
          failure,
          waiting,
        }));
      return { from, conversation, shown };
    };

    it('settles that one first, under its own name, and then sends the new one', async () => {
      const { from, conversation } = await unanswered({
        say: [turn(), done('Second answer')],
        read: [done('First answer')],
      });
      const seen: string[] = [];
      conversation.subscribe(() => {
        const { exchanges, phase: at } = conversation.getState();
        const [first, second] = exchanges;
        seen.push(`${at}:${first?.turn?.status}:${second?.waiting}:${second?.turn?.status}`);
      });
      expect(conversation.send('Second')).toBe(true);
      // It is in the thread at once, and no third one fits in while two are under way.
      expect(conversation.getState().exchanges[1]).toMatchObject({ text: 'Second', waiting: true });
      expect(conversation.send('Third')).toBe(false);
      await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
      expect(bodies(from)).toEqual([
        { turnId: 'id-1', text: 'First' },
        { turnId: 'id-2', text: 'Second', conversationId: 'talk-1' },
      ]);
      expect(conversation.getState().exchanges.map((entry) => entry.turn?.reply)).toEqual([
        'First answer',
        'Second answer',
      ]);
      // The new one left only after the first had its answer.
      expect([...new Set(seen)]).toEqual([
        'idle:undefined:true:undefined',
        'working:undefined:true:undefined',
        'working:working:true:undefined',
        'idle:done:true:undefined',
        'working:done:undefined:undefined',
        'idle:done:undefined:done',
      ]);
    });

    it('keeps both when the first cannot be settled, and goes on from there on request', async () => {
      const { from, conversation, shown } = await unanswered({
        say: [...lost, ...lost, done('1'), done('2'), done('3')],
      });
      conversation.send('Second');
      await vi.waitFor(() =>
        expect(shown()).toMatchObject([
          { text: 'First', failure: 'offline' },
          { text: 'Second', waiting: true },
        ]),
      );
      expect(phase(conversation)).toBe('idle');
      expect(conversation.getState().current?.text).toBe('First');
      // One more only joins the others, and the first gets another chance.
      conversation.send('Third');
      await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
      expect(shown()).toMatchObject([{}, { waiting: true }, { text: 'Third', waiting: true }]);
      expect(new Set(texts(from))).toEqual(new Set(['First']));

      from.say.mockClear();
      conversation.retry();
      await vi.waitFor(() => expect(shown()[2]?.reply).toBe('3'));
      expect(texts(from)).toEqual(['First', 'Second', 'Third']);
      expect(shown().map(({ reply }) => reply)).toEqual(['1', '2', '3']);
    });

    it('is not misled by a refusal that says nothing about the first', async () => {
      const { from, conversation, shown } = await unanswered({
        say: [new CallError('rate_limited'), done('1'), done('2')],
      });
      conversation.send('Second');
      await vi.waitFor(() =>
        expect(shown()).toMatchObject([{ failure: 'rate_limited' }, { waiting: true }]),
      );
      conversation.retry();
      await vi.waitFor(() => expect(shown()[1]?.reply).toBe('2'));
      expect(texts(from)).toEqual(['First', 'First', 'Second']);
    });

    it.each([
      ['refused', new CallError('agent_daily_limit'), 'agent_daily_limit'],
      ['a turn that failed', turn({ status: 'failed', error: 'unavailable' }), 'unavailable'],
    ])('goes on when the first turns out to be %s', async (_, answer, failure) => {
      const { from, conversation, shown } = await unanswered({ say: [answer, done('2')] });
      conversation.send('Second');
      await vi.waitFor(() => expect(shown()).toMatchObject([{ failure }, { reply: '2' }]));
      // The visitor wrote something else, so the first is not asked anew.
      expect(texts(from)).toEqual(['First', 'Second']);
    });

    it('lets the visitor decide about a message the first one drafted before it goes on', async () => {
      const draft = { name: 'Dana', contact: 'dana@example.com', note: 'Call me' };
      const steps = [{ kind: 'message', sent: true } as const];
      const { from, conversation, shown } = await unanswered({
        say: [turn({ status: 'confirm', draft }), done('2')],
        decide: [turn({ status: 'done', steps, reply: '1' })],
      });
      conversation.send('Second');
      await vi.waitFor(() => expect(phase(conversation)).toBe('confirm'));
      expect(shown()[1]?.waiting).toBe(true);
      expect(texts(from)).toEqual(['First']);
      conversation.edit({ ...draft, note: 'Call me after six' });
      expect(conversation.getState().exchanges[0]?.written?.note).toBe('Call me after six');
      conversation.decide({ approve: true });
      await vi.waitFor(() => expect(shown()).toMatchObject([{ reply: '1' }, { reply: '2' }]));
    });

    it('looks for an answer the server still has in hand before the new one is sent', async () => {
      const from = port({
        say: [turn(), done('2')],
        read: [...Array.from({ length: 7 }, offline), done('1')],
      });
      const conversation = start(from);
      conversation.send('First');
      await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.failure).toBe('offline'));
      conversation.send('Second');
      await vi.waitFor(() => expect(conversation.getState().exchanges[1]?.turn?.reply).toBe('2'));
      expect(conversation.getState().exchanges[0]?.turn?.reply).toBe('1');
      expect(texts(from)).toEqual(['First', 'Second']);
    });

    it('sends the new one at once when the first was refused for certain', async () => {
      const from = port({ say: [new CallError('busy'), done('2')] });
      const conversation = start(from);
      conversation.send('First');
      await vi.waitFor(() => expect(conversation.getState().exchanges[0]?.failure).toBe('busy'));
      conversation.send('Second');
      expect(conversation.getState().exchanges[1]?.waiting).toBeUndefined();
      await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
      expect(texts(from)).toEqual(['First', 'Second']);
    });
  });

  describe('with a card that waited too long', () => {
    const draft = { name: 'Dana', contact: 'dana@example.com', note: 'Call me' };
    const written = { ...draft, note: 'Call me after six' };
    const open = turn({ status: 'confirm', draft });
    const over = turn({ status: 'failed', error: 'unavailable' });
    async function waiting(answers: Parameters<typeof port>[0]) {
      const from = port({ say: [open], ...answers });
      const conversation = start(from);
      conversation.send('Please tell the owner');
      await vi.waitFor(() => expect(phase(conversation)).toBe('confirm'));
      conversation.edit(written);
      return { from, conversation, last: () => conversation.getState().exchanges.at(-1)! };
    }

    it('says so after the visitor pressed send, and keeps what they wrote', async () => {
      const { from, conversation, last } = await waiting({ decide: [over] });
      conversation.decide({ approve: true, ...written });
      await vi.waitFor(() => expect(phase(conversation)).toBe('idle'));
      expect(last()).toMatchObject({ ending: 'lapsed', written });
      conversation.retry();
      expect(from.say).toHaveBeenCalledTimes(1);
    });

    it('finds out by itself, and looks without disturbing a card that still waits', async () => {
      const { from, conversation, last } = await waiting({ read: [open, over] });
      conversation.check();
      conversation.check();
      await vi.waitFor(() => expect(from.read).toHaveBeenCalledTimes(1));
      await Promise.resolve();
      expect(last()).toMatchObject({ written, turn: { status: 'confirm' } });
      conversation.check();
      await vi.waitFor(() => expect(last()).toMatchObject({ ending: 'lapsed', written }));
    });

    it('lets the decision count when a look comes back after it', async () => {
      let release: (view: ITurnView) => void = () => undefined;
      const { from, conversation, last } = await waiting({
        decide: [turn({ status: 'done', reply: 'Sent', steps: [{ kind: 'message', sent: true }] })],
      });
      from.read.mockImplementation(() => new Promise((resolve) => (release = resolve)));
      conversation.check();
      conversation.decide({ approve: true, ...written });
      release(over);
      await vi.waitFor(() => expect(last().turn?.reply).toBe('Sent'));
      expect(last().ending).toBeUndefined();
    });

    it('only says that nothing was sent to a visitor who turned it down', async () => {
      const { conversation, last } = await waiting({ decide: [over] });
      conversation.decide({ approve: false });
      await vi.waitFor(() => expect(last().ending).toBe('declined'));
    });

    it('starts from the new draft when the agent writes another one in the same turn', async () => {
      const second = { ...draft, note: 'Something else' };
      const { conversation, last } = await waiting({
        decide: [turn({ status: 'working', steps: [{ kind: 'message', sent: false }] })],
        read: [
          turn({ status: 'confirm', draft: second, steps: [{ kind: 'message', sent: false }] }),
        ],
      });
      conversation.decide({ approve: false });
      await vi.waitFor(() => expect(last().written).toEqual(second));
    });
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
    expect(from.say.mock.calls[1]?.[0]).toEqual({ turnId: 'id-2', text: 'New' });
  });
});

describe('randomTurnId', () => {
  it('is as long as the server asks, safe in an address, and never the same', () => {
    const ids = Array.from({ length: 200 }, randomTurnId);
    expect(ids.every((id) => /^[\w-]{22}$/u.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
