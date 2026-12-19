import { CODE_DIGITS, CodeInput } from '@robota-sdk/service-kit/web';
import type { ComponentProps } from 'react';

const BOXES = Array.from({ length: CODE_DIGITS }, (_, index) => index);

/** The digits in boxes of their own. Underneath it is one field, which a screen reader meets whole. */
export function CodeField(props: ComponentProps<typeof CodeInput>) {
  const { value } = props;
  return (
    <span className="code-field">
      <CodeInput
        {...props}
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
