import type { InputHTMLAttributes, Ref } from 'react';

import { CODE_DIGITS } from '../sign-in/code.js';

/** A full-width keyboard types the same digits in another form. */
const digitsOf = (text: string) => text.normalize('NFKC').replace(/\D/gu, '').slice(0, CODE_DIGITS);

interface ICodeInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange'
> {
  ref?: Ref<HTMLInputElement>;
  value: string;
  onChange: (digits: string) => void;
  /** Called once the last digit is there, typed, pasted or filled in by the phone. */
  onComplete: (digits: string) => void;
}

/** One field for the whole code, so paste, dictation and the phone's suggestion from the mail all work. */
export function CodeInput({ ref, value, onChange, onComplete, ...rest }: ICodeInputProps) {
  const take = (text: string) => {
    const digits = digitsOf(text);
    if (digits === value) return;
    onChange(digits);
    if (digits.length === CODE_DIGITS) onComplete(digits);
  };
  return (
    <input
      {...rest}
      ref={ref}
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]*"
      value={value}
      onChange={(event) => take(event.target.value)}
      // Whoever pastes a code means it instead of the digits that stand there.
      onPaste={(event) => {
        event.preventDefault();
        const text = event.clipboardData.getData('text');
        if (!rest.readOnly && digitsOf(text)) take(text);
      }}
    />
  );
}
