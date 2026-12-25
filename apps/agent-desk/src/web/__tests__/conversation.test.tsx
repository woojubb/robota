// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallError } from '@robota-sdk/service-kit/web';

import type { ITurnView } from '../../shared/contract';
import { Conversation } from '../chat/Conversation';
import { useConversation, type ITurnPort } from '../chat/turn';
import en from '../messages/en.json';
import { createWords, WordsContext } from '../words';
import { browserGaps } from './fake-api';

const { failure } = createWords('en', en);
const turn = (part: Partial<ITurnView>): ITurnView => ({
  id: 'turn-1',
  conversationId: 'talk-1',
  status: 'done',
  steps: [],
  ...part,
});

function open(port: Partial<ITurnPort>, limitNote?: ReactNode) {
  const unexpected = () => Promise.reject(new Error('Unexpected request'));
  function Page() {
    const held = useConversation(() => ({
      say: unexpected,
      read: unexpected,
      decide: unexpected,
      ...port,
    }));
    return (
      <Conversation
        {...held}
        agent={{ name: 'Desk', greeting: 'Hello', starters: ['Hours?'] }}
        limitNote={limitNote}
      />
    );
  }
  const { container } = render(
    <WordsContext value={createWords('en', en)}>
      <Page />
    </WordsContext>,
  );
  return { container, thread: container.querySelector('.thread')! };
}

/** Asks something that gets lost, and lets the second pass after which it is sent again by itself. */
async function askAndRest() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
  } finally {
    vi.useRealTimers();
  }
}

describe('Conversation', () => {
  beforeEach(browserGaps);
  afterEach(cleanup);

  it('asks a starter question, shows what was looked up, and announces the answer once', async () => {
    const steps = [{ kind: 'search' as const, query: 'hours', titles: ['Opening hours'] }];
    const { container, thread } = open({ say: async () => turn({ steps, reply: 'From nine.' }) });
    const starter = screen.getByRole('button', { name: 'Hours?' });
    starter.focus();
    fireEvent.click(starter);
    await waitFor(() => expect(container.querySelector('.exchanges .reply')).toBeTruthy());
    expect(container.querySelector('.steps')?.textContent).toBe('Looked up “hours”Opening hours');
    expect(container.querySelector('[aria-live]')?.textContent).toBe('From nine.');
    // The button that had the focus is gone.
    expect(document.activeElement).toBe(thread);
  });

  it('sends the message as the visitor changed it, and only when told to', async () => {
    const draft = { name: 'Dana', contact: '', note: 'Call me' };
    const decide = vi.fn<ITurnPort['decide']>(async () =>
      turn({ steps: [{ kind: 'message', sent: true }], reply: 'Done.' }),
    );
    const { thread } = open({ say: async () => turn({ status: 'confirm', draft }), decide });
    fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
    const contact = await screen.findByLabelText(en.chat.cardContact);
    expect(screen.getByText(/Whoever runs Desk finds this on their desk/u)).toBeTruthy();
    const send = screen.getByRole<HTMLButtonElement>('button', { name: en.chat.cardSend });
    // Nobody could answer it yet.
    expect(send.disabled).toBe(true);
    fireEvent.change(contact, { target: { value: 'dana@example.com' } });
    expect(decide).not.toHaveBeenCalled();
    fireEvent.click(send);
    await screen.findByText(en.chat.messageSent);
    expect(decide.mock.calls[0]?.[1]).toEqual({
      approve: true,
      ...draft,
      contact: 'dana@example.com',
    });
    expect(document.activeElement).toBe(thread);
  });

  const draft = { name: 'Dana', contact: 'dana@example.com', note: 'Call me' };

  it('says that a message went out though the answer did not come, and offers nothing to send', async () => {
    const steps = [{ kind: 'message' as const, sent: true }];
    const { container } = open({
      say: async () => turn({ status: 'confirm', draft }),
      decide: async () => turn({ status: 'failed', error: 'unavailable', steps }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
    fireEvent.click(await screen.findByRole('button', { name: en.chat.cardSend }));
    await screen.findByText(en.chat.sentNoAnswer);
    expect(screen.getByText(en.chat.messageSent)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.chat.sendAgain })).toBeNull();
    expect(container.querySelector('[role=alert]')).toBeNull();
  });

  it('notices a card that waited too long when the tab is back, and asks again with what was written', async () => {
    const say = vi
      .fn<ITurnPort['say']>()
      .mockResolvedValueOnce(turn({ status: 'confirm', draft }))
      .mockResolvedValueOnce(turn({ id: 'turn-2', reply: 'Here is a new one.' }));
    const read = vi.fn<ITurnPort['read']>(async () =>
      turn({ status: 'failed', error: 'unavailable' }),
    );
    open({ say, read });
    fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
    const note = await screen.findByLabelText(en.chat.cardNote);
    fireEvent.change(note, { target: { value: 'Call me after six' } });
    expect(read).not.toHaveBeenCalled();
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText(en.chat.lapsedText);
    expect(screen.queryByRole('button', { name: en.chat.cardSend })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.chat.askAgain }));
    // Once in the thread and once for a screen reader.
    expect(await screen.findAllByText('Here is a new one.')).toHaveLength(2);
    const [first, second] = say.mock.calls.map(([body]) => body);
    expect(second?.text).toContain('Call me after six');
    expect(second?.text).toContain('Dana, dana@example.com');
    expect(second?.turnId).not.toBe(first?.turnId);
    // Only the newest exchange offers anything.
    expect(screen.queryByRole('button', { name: en.chat.askAgain })).toBeNull();
    expect(screen.getByText(en.chat.messageNotSent)).toBeTruthy();
  });

  it('keeps a failed message and offers the way on that fits the reason', async () => {
    const say = vi
      .fn<ITurnPort['say']>()
      .mockRejectedValueOnce(new CallError('busy'))
      .mockRejectedValueOnce(new CallError('agent_daily_limit'));
    const { container } = open({ say });
    fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
    await screen.findByText(en.errors.busy);
    expect(container.querySelector('.said')?.textContent).toContain('Hours?');
    fireEvent.click(screen.getByRole('button', { name: en.chat.sendAgain }));
    await screen.findByText(failure('agent_daily_limit'));
    // Nothing helps before tomorrow, so nothing is offered.
    expect(container.querySelector('.failed button')).toBeNull();
    expect(say).toHaveBeenCalledTimes(2);
  });

  it('shows a message that waits for a lost one, and reads out the answer to each', async () => {
    const gone = (): Promise<never> => Promise.reject(new CallError('rate_limited', true));
    let first: (answer: ITurnView) => void = () => undefined;
    let second: (answer: ITurnView) => void = () => undefined;
    const say = vi
      .fn<ITurnPort['say']>()
      .mockImplementationOnce(gone)
      .mockRejectedValueOnce(new CallError('rate_limited'))
      .mockReturnValueOnce(new Promise((resolve) => (first = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (second = resolve)));
    const { container } = open({ say });
    const spoken = () => container.querySelector('[aria-live]')?.textContent;
    await askAndRest();
    expect(screen.getByText(en.errors.rate_limited)).toBeTruthy();

    const box = screen.getByLabelText(en.chat.composerLabel);
    fireEvent.change(box, { target: { value: 'And on Sunday?' } });
    fireEvent.click(screen.getByRole('button', { name: en.chat.send }));
    const [asked, next] = container.querySelectorAll('.exchanges > li');
    expect(asked?.textContent).toContain(en.chat.reading);
    expect(next?.textContent).toContain('And on Sunday?');
    expect(next?.textContent).toContain(en.chat.waiting);
    expect(next?.textContent).not.toContain(en.chat.reading);
    expect(spoken()).toBe(en.chat.waiting);

    first(turn({ reply: 'From nine.' }));
    await waitFor(() => expect(next?.textContent).toContain(en.chat.reading));
    expect(asked?.textContent).toContain('From nine.');
    expect(screen.queryByText(en.chat.waiting)).toBeNull();
    expect(spoken()).toBe('From nine.');
    second(turn({ id: 'turn-2', reply: 'Closed.' }));
    await waitFor(() => expect(spoken()).toBe('Closed.'));
  });

  it('offers another try at the lost message while the next one waits', async () => {
    const say = vi.fn<ITurnPort['say']>().mockRejectedValue(new CallError('rate_limited'));
    say.mockRejectedValueOnce(new CallError('offline'));
    const { container } = open({ say });
    await askAndRest();
    expect(screen.getByText(en.errors.rate_limited)).toBeTruthy();
    const box = screen.getByLabelText(en.chat.composerLabel);
    fireEvent.change(box, { target: { value: 'And on Sunday?' } });
    fireEvent.click(screen.getByRole('button', { name: en.chat.send }));
    await screen.findByText(en.errors.rate_limited);
    const [asked, next] = container.querySelectorAll('.exchanges > li');
    expect(asked?.querySelector('.failed button')?.textContent).toBe(en.chat.sendAgain);
    expect(next?.textContent).toContain('And on Sunday?');
    expect(next?.textContent).toContain(en.chat.waiting);
    expect(next?.querySelector('button')).toBeNull();
  });

  it.each(['agent_daily_limit', 'owner_daily_limit'] as const)(
    'says what %s means and leads on from there when the page can',
    async (code) => {
      const say = () => Promise.reject(new CallError(code));
      const { container } = open({ say }, <a href="/app">The count</a>);
      fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
      await screen.findByText(failure(code));
      expect(container.querySelector('.failed a')?.textContent).toBe('The count');
      expect(container.querySelector('.failed button')).toBeNull();
    },
  );

  describe('says what the agent did', () => {
    const answer = async (part: Partial<ITurnView>) => {
      const { container } = open({ say: async () => turn({ reply: 'From nine.', ...part }) });
      fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
      await waitFor(() => expect(container.querySelector('.exchanges .reply')).toBeTruthy());
      return container.querySelector('.exchanges')!.textContent;
    };

    it('when it read everything it was given', async () => {
      const search = { kind: 'search' as const, query: 'hours', titles: [], all: true as const };
      const text = await answer({ steps: [search] });
      expect(text).toContain(en.chat.readAll);
      expect(text).not.toContain(en.chat.foundNothing);
    });

    it('when the answer stops before its end, and how to get the rest', async () => {
      expect(await answer({ cut: true })).toContain(en.chat.cut);
      cleanup();
      expect(await answer({})).not.toContain(en.chat.cut);
    });

    it('when the visitor kept a message to themselves, and who reads the conversation', async () => {
      expect(await answer({ steps: [{ kind: 'message', sent: false }] })).toContain(
        en.chat.messageNotSent,
      );
      expect(en.chat.messageNotSent).toMatch(/No message was sent.*can still read/u);
    });
  });

  it.each([
    ['the message is refused', () => Promise.reject(new CallError('of_a_newer_version' as 'busy'))],
    [
      'the answer fails',
      async () => turn({ status: 'failed', error: 'of_a_newer_version' as 'busy' }),
    ],
  ])('asks to reload when %s for a reason this page does not know', async (_, say) => {
    const { container } = open({ say });
    fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
    await screen.findByText(en.errors.unknown);
    expect(container.textContent).not.toContain('of_a_newer_version');
  });

  it('says what is missing while a message cannot be sent', async () => {
    const empty = { name: '', contact: '', note: '' };
    open({ say: async () => turn({ status: 'confirm', draft: empty }) });
    fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
    const send = await screen.findByRole<HTMLButtonElement>('button', { name: en.chat.cardSend });
    const missing = () => {
      const note = document.getElementById(send.getAttribute('aria-describedby') ?? '');
      return note?.textContent;
    };
    expect(missing()).toBe(en.chat.cardNeedsNote);
    const write = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    write(en.chat.cardNote, 'Call me');
    expect(missing()).toBe(en.chat.cardNeedsContact);
    write(en.chat.cardContact, 'dana@example.com');
    expect(missing()).toBeUndefined();
    expect(send.disabled).toBe(false);
  });

  it.each(['visitor_daily_limit', 'service_daily_limit', 'paused'] as const)(
    'offers no other try when nothing helps for now: %s',
    async (code) => {
      const { container } = open({ say: () => Promise.reject(new CallError(code)) });
      fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
      await screen.findByText(failure(code));
      expect(container.querySelector('.failed button')).toBeNull();
    },
  );

  it('offers another try once the day of a limit is over', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      vi.setSystemTime(new Date('2026-12-19T23:50:00Z'));
      open({ say: () => Promise.reject(new CallError('agent_daily_limit')) });
      fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
      await waitFor(() => expect(document.querySelector('.failed')).toBeTruthy());
      expect(screen.queryByRole('button', { name: en.chat.sendAgain })).toBeNull();
      vi.setSystemTime(new Date('2026-12-20T00:01:00Z'));
      act(() => void vi.advanceTimersByTime(60_000));
      expect(screen.getByRole('button', { name: en.chat.sendAgain })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks before a conversation is started over', async () => {
    const { container } = open({ say: () => Promise.reject(new CallError('conversation_full')) });
    const said = () => container.querySelectorAll('.said').length;
    fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
    fireEvent.click(await screen.findByRole('button', { name: en.common.startOver }));
    expect(screen.getByText(en.chat.startOverText)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.chat.startOverStay }));
    expect(said()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: en.common.startOver }));
    const window = within(screen.getByRole('dialog'));
    fireEvent.click(window.getByRole('button', { name: en.common.startOver }));
    expect(said()).toBe(0);
  });

  it('says that an answer takes longer than usual, with the way out beside it', async () => {
    vi.useFakeTimers();
    try {
      const { container } = open({ say: () => new Promise(() => undefined) });
      fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
      act(() => void vi.advanceTimersByTime(19_000));
      expect(screen.queryByText(en.chat.slow)).toBeNull();
      // Until then it takes no room either: the message and what the agent does.
      expect(container.querySelector('.exchanges > li')?.children).toHaveLength(2);
      act(() => void vi.advanceTimersByTime(2_000));
      expect(screen.getByText(en.chat.slow)).toBeTruthy();
      expect(screen.getByRole('button', { name: en.common.startOver })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
