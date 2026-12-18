// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LIMITS } from '../../shared/contract';
import { Composer } from '../chat/Composer';
import en from '../messages/en.json';
import { createWords, WordsContext } from '../words';
import korean from './__fixtures__/korean.json';

function open({ busy = false, sent = true } = {}) {
  const onSend = vi.fn((_text: string) => sent);
  render(
    <WordsContext value={createWords('en', en)}>
      <Composer onSend={onSend} busy={busy} />
    </WordsContext>,
  );
  const box = screen.getByLabelText<HTMLTextAreaElement>(en.chat.composerLabel);
  const type = (value: string) => fireEvent.change(box, { target: { value } });
  return { onSend, box, type };
}

describe('Composer', () => {
  afterEach(cleanup);

  it('sends with Enter, clears the box, and breaks the line with Shift and Enter', () => {
    const { onSend, box, type } = open();
    type('Hello');
    // `fireEvent` returns false when the page took the key for itself.
    expect(fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(box, { key: 'Enter' })).toBe(false);
    expect(onSend).toHaveBeenCalledWith('Hello');
    expect(box.value).toBe('');
  });

  it('leaves Enter to the input method while a syllable is being composed', () => {
    const { onSend, box, type } = open();
    fireEvent.compositionStart(box);
    type(korean.composing);
    expect(fireEvent.keyDown(box, { key: 'Enter', keyCode: 13, isComposing: true })).toBe(true);
    // Safari ends the composition first and then reports the same key only by its code.
    fireEvent.compositionEnd(box);
    expect(fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })).toBe(true);
    expect(onSend).not.toHaveBeenCalled();

    type(korean.composed);
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(korean.composed);
  });

  it('keeps the text when it was not sent, and waits while an answer is on its way', () => {
    const refused = open({ sent: false });
    refused.type('Hello');
    fireEvent.keyDown(refused.box, { key: 'Enter' });
    expect(refused.box.value).toBe('Hello');
    cleanup();

    const { onSend, box, type } = open({ busy: true });
    type('Next');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(box.value).toBe('Next');
  });

  it('says how much is too much and does not send it', () => {
    const { onSend, box, type } = open();
    type('a'.repeat(LIMITS.messageChars + 3));
    expect(screen.getByText('3 characters too long')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
  });
});
