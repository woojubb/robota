// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '../messages/en.json';
import { Window } from '../ui/kit';
import { createWords, WordsContext } from '../words';
import { browserGaps } from './fake-api';

describe('a window over another one', () => {
  const outer = vi.fn();
  const inner = vi.fn();
  const windows = () => {
    render(
      <WordsContext value={createWords('en', en)}>
        <Window title="Outer" onClose={outer}>
          <Window title="Inner" onClose={inner}>
            <button type="button">Inside</button>
          </Window>
        </Window>
      </WordsContext>,
    );
    const [first, second] = document.querySelectorAll('dialog');
    return [first!, second!] as const;
  };
  beforeEach(() => {
    browserGaps();
    outer.mockClear();
    inner.mockClear();
  });
  afterEach(cleanup);

  it('alone answers the Escape that was pressed in it, and the browser does not', () => {
    windows();
    const heard = vi.fn();
    addEventListener('keydown', heard);
    const press = createEvent.keyDown(screen.getByText('Inside'), { key: 'Escape' });
    fireEvent(screen.getByText('Inside'), press);
    removeEventListener('keydown', heard);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    expect(press.defaultPrevented).toBe(true);
    expect(heard).not.toHaveBeenCalled();
  });

  it('is asked to close by the browser on its own', () => {
    const [, second] = windows();
    const cancel = new Event('cancel', { cancelable: true });
    fireEvent(second, cancel);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    expect(cancel.defaultPrevented).toBe(true);
  });

  it('is there again, and asked, when the browser closed it without asking', () => {
    const [first] = windows();
    first.open = false;
    fireEvent(first, new Event('close'));
    expect(first.open).toBe(true);
    expect(outer).toHaveBeenCalledTimes(1);
    expect(inner).not.toHaveBeenCalled();
  });
});
