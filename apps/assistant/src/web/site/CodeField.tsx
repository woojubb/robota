/**
 * Six digits in six boxes. Underneath it is one field, so that pasting, the browser's suggestion from the
 * mail and a screen reader all meet the whole code, and the next box is reached by typing.
 */
import type { InputHTMLAttributes, Ref } from 'react';

export const CODE_DIGITS = 6;
const BOXES = Array.from({ length: CODE_DIGITS }, (_, index) => index);

/** A full-width keyboard types the same digits in another form. */
const digitsOf = (text: string) => text.normalize('NFKC').replace(/\D/gu, '').slice(0, CODE_DIGITS);

type TInput = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>;

export function CodeField({
  ref,
  value,
  onChange,
  ...rest
}: TInput & {
  ref?: Ref<HTMLInputElement>;
  value: string;
  onChange: (digits: string) => void;
}) {
  return (
    <span className="code-field">
      <input
        {...rest}
        ref={ref}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={value}
        onChange={(event) => onChange(digitsOf(event.target.value))}
        onPaste={(event) => {
          const digits = digitsOf(event.clipboardData.getData('text'));
          event.preventDefault();
          if (digits) onChange(digits);
        }}
        // There is no caret to see, so typing always goes on at the end.
        onSelect={({ currentTarget: input }) =>
          input.setSelectionRange(input.value.length, input.value.length)
        }
      />
      <span aria-hidden="true">
        {BOXES.map((index) => (
          <i key={index} data-next={index === value.length ? '' : undefined}>
            {value[index]}
          </i>
        ))}
      </span>
    </span>
  );
}
