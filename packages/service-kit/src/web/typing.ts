import { useState, type ChangeEvent } from 'react';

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
