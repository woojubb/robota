import type { InputHTMLAttributes, Ref } from 'react';

export const CODE_DIGITS = 6;

interface ICodeInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange'
> {
  ref?: Ref<HTMLInputElement>;
  value: string;
  onChange: (code: string) => void;
  /** Called once the last digit is there, typed, pasted or filled in by the phone. */
  onComplete: (code: string) => void;
}

/** One box for the whole code, so paste, dictation and the phone's suggestion from the mail all work. */
export function CodeInput({ ref, value, onChange, onComplete, ...rest }: ICodeInputProps) {
  return (
    <input
      {...rest}
      ref={ref}
      className="input code"
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]*"
      value={value}
      onChange={(event) => {
        const digits = event.target.value
          // A full-width keyboard types the same digits in another form.
          .normalize('NFKC')
          .replace(/\D/gu, '')
          .slice(0, CODE_DIGITS);
        if (digits === value) return;
        onChange(digits);
        if (digits.length === CODE_DIGITS) onComplete(digits);
      }}
    />
  );
}
