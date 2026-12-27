// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { useMessageComposer } from './react.js';

afterEach(cleanup);

function Editor({ send, blocked = false }: { send: (text: string) => boolean; blocked?: boolean }) {
  const [text, write] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const composer = useMessageComposer({ box, text, write, send, blocked });
  return (
    <form onSubmit={composer.onSubmit}>
      <textarea ref={box} {...composer.field} />
      <button disabled={!composer.canSend}>Send</button>
    </form>
  );
}

it('leaves composing Enter, the input method key and newlines to the editor', () => {
  const send = vi.fn(() => true);
  const view = render(<Editor send={send} />);
  const box = view.getByRole('textbox');
  fireEvent.change(box, { target: { value: 'hello' } });
  for (const key of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }]) {
    expect(fireEvent.keyDown(box, { key: 'Enter', ...key })).toBe(true);
  }
  expect(send).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(box, { key: 'Enter' })).toBe(false);
  expect(send).toHaveBeenCalledExactlyOnceWith('hello');
});

it('keeps a blocked or refused draft, sends the exact input and clears only that editor', () => {
  const send = vi.fn(() => false);
  const view = render(
    <>
      <Editor send={send} blocked />
      <Editor send={send} />
    </>,
  );
  const [first, second] = Array.from(view.container.querySelectorAll('textarea'));
  fireEvent.change(first, { target: { value: 'pending' } });
  fireEvent.keyDown(first, { key: 'Enter' });
  fireEvent.change(second, { target: { value: '   ' } });
  fireEvent.keyDown(second, { key: 'Enter' });
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(second, { target: { value: ' keep ' } });
  fireEvent.keyDown(second, { key: 'Enter' });
  expect(send).toHaveBeenCalledExactlyOnceWith(' keep ');
  expect(second.value).toBe(' keep ');
  send.mockReturnValue(true);
  fireEvent.click(view.getAllByRole('button')[1]);
  expect(second.value).toBe('');
  expect(document.activeElement).toBe(second);
  expect(first.value).toBe('pending');
});
