// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ITurnView } from '../../shared/contract';
import { ApiError } from '../api';
import { Conversation } from '../chat/Conversation';
import { useConversation, type ITurnPort } from '../chat/turn';
import en from '../messages/en.json';
import { createWords, WordsContext } from '../words';

const turn = (part: Partial<ITurnView>): ITurnView => ({
  id: 'turn-1',
  conversationId: 'talk-1',
  status: 'done',
  steps: [],
  ...part,
});

function open(port: Partial<ITurnPort>) {
  const unexpected = () => Promise.reject(new Error('Unexpected request'));
  function Page() {
    const held = useConversation(() => ({
      say: unexpected,
      read: unexpected,
      decide: unexpected,
      ...port,
    }));
    return (
      <Conversation {...held} agent={{ name: 'Desk', greeting: 'Hello', starters: ['Hours?'] }} />
    );
  }
  const { container } = render(
    <WordsContext value={createWords('en', en)}>
      <Page />
    </WordsContext>,
  );
  return { container, thread: container.querySelector('.thread')! };
}

describe('Conversation', () => {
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
      .mockRejectedValueOnce(new ApiError('busy'))
      .mockRejectedValueOnce(new ApiError('agent_daily_limit'));
    const { container } = open({ say });
    fireEvent.click(screen.getByRole('button', { name: 'Hours?' }));
    await screen.findByText(en.errors.busy);
    expect(container.querySelector('.said')?.textContent).toContain('Hours?');
    fireEvent.click(screen.getByRole('button', { name: en.chat.sendAgain }));
    await screen.findByText(en.errors.agent_daily_limit);
    // Nothing helps before tomorrow, so nothing is offered.
    expect(container.querySelector('.failed button')).toBeNull();
    expect(say).toHaveBeenCalledTimes(2);
  });
});
