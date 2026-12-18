// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CodeInput } from '../site/app/CodeInput';

function open() {
  const onComplete = vi.fn();
  function Page() {
    const [code, setCode] = useState('');
    return <CodeInput aria-label="Code" value={code} onChange={setCode} onComplete={onComplete} />;
  }
  render(<Page />);
  const box = screen.getByLabelText<HTMLInputElement>('Code');
  const enter = (value: string) => fireEvent.change(box, { target: { value } });
  return { box, enter, onComplete };
}

describe('CodeInput', () => {
  afterEach(cleanup);

  it('is one box a phone can fill in from the message', () => {
    const { box } = open();
    expect(box.inputMode).toBe('numeric');
    expect(box.autocomplete).toBe('one-time-code');
    // A maximum length would cut a pasted code that has a space in it.
    expect(box.maxLength).toBe(-1);
  });

  it('submits itself once, with the sixth digit', () => {
    const { enter, onComplete } = open();
    for (const part of ['1', '12', '123', '1234', '12345']) enter(part);
    expect(onComplete).not.toHaveBeenCalled();
    enter('123456');
    expect(onComplete).toHaveBeenCalledWith('123456');
    enter('1234567');
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it.each(['123 456', ' 123-456\n', 'Code: 123456', '\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16'])(
    'takes a pasted code whatever is around its digits: %j',
    (pasted) => {
      const { box, enter, onComplete } = open();
      enter(pasted);
      expect(box.value).toBe('123456');
      expect(onComplete).toHaveBeenCalledExactlyOnceWith('123456');
    },
  );
});
