import { useState, type ChangeEvent, type KeyboardEvent } from 'react';

/** What browsers report for a key that an input method is still using, also right after it finished. */
const INPUT_METHOD_KEY = 229;

/** An Enter that picks a syllable or a candidate belongs to the input method, not to the page. */
export const isComposing = ({ nativeEvent, keyCode }: KeyboardEvent): boolean =>
  nativeEvent.isComposing || keyCode === INPUT_METHOD_KEY;

const plain = (words: string) => words.trim().normalize('NFC').toLowerCase();

/** For what cannot be taken back: confirmed once the words that are asked for stand in the field. */
export function useTyped(expected: string) {
  const [typed, setTyped] = useState('');
  return {
    confirmed: plain(typed) === plain(expected),
    field: {
      value: typed,
      autoComplete: 'off',
      autoCapitalize: 'none',
      spellCheck: false,
      onChange: (event: ChangeEvent<HTMLInputElement>) => setTyped(event.target.value),
    },
  };
}
