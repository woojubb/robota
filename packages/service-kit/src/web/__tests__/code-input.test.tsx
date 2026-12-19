// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CodeInput } from '../CodeInput.js';

function open(given: { readOnly?: boolean } = {}) {
  const onComplete = vi.fn();
  function Page() {
    const [code, setCode] = useState('');
    const rest = { ...given, value: code, onChange: setCode, onComplete };
    return <CodeInput aria-label="Code" {...rest} />;
  }
  render(<Page />);
  const box = screen.getByLabelText<HTMLInputElement>('Code');
  const enter = (value: string) => fireEvent.change(box, { target: { value } });
  const paste = (text: string) => fireEvent.paste(box, { clipboardData: { getData: () => text } });
  return { box, enter, paste, onComplete };
}

describe('the field for a mailed code', () => {
  afterEach(cleanup);

  it('is one field a phone can fill in from the message', () => {
    const { box } = open();
    expect(box.inputMode).toBe('numeric');
    expect(box.autocomplete).toBe('one-time-code');
    // A maximum length would cut a pasted code that has a space in it.
    expect(box.maxLength).toBe(-1);
  });

  it('says once that the code is complete, with the last digit', () => {
    const { enter, onComplete } = open();
    for (const part of ['1', '12', '123', '1234', '12345']) enter(part);
    expect(onComplete).not.toHaveBeenCalled();
    enter('123456');
    enter('1234567');
    expect(onComplete).toHaveBeenCalledExactlyOnceWith('123456');
  });

  it.each(['123 456', ' 123-456\n', 'Code: 123456', '\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16'])(
    'takes a code whatever is around its digits: %j',
    (text) => {
      const { box, enter, onComplete } = open();
      enter(text);
      expect(box.value).toBe('123456');
      expect(onComplete).toHaveBeenCalledExactlyOnceWith('123456');
    },
  );

  it('puts a pasted code in the place of what was typed, and leaves it when there is none in it', () => {
    const { box, enter, paste, onComplete } = open();
    enter('12');
    paste('hello');
    expect(box.value).toBe('12');
    paste('345 678');
    expect(box.value).toBe('345678');
    expect(onComplete).toHaveBeenCalledExactlyOnceWith('345678');
  });

  it('takes nothing while a code is being checked', () => {
    const { box, paste, onComplete } = open({ readOnly: true });
    paste('345678');
    expect([box.value, onComplete.mock.calls.length]).toEqual(['', 0]);
  });
});
