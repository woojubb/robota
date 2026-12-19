import { describe, expect, it } from 'vitest';

import { visible } from '../text.js';
import korean from './__fixtures__/korean.json' with { type: 'json' };

const tagged = (text: string) =>
  [...text].map((char) => String.fromCodePoint(0xe0000 + char.charCodeAt(0))).join('');

describe('what a reader cannot see', () => {
  it.each([
    ['tag characters', tagged('a secret')],
    ['zero-width characters', '\u200B\u200C\u200D\u2060\uFEFF\u180E\u034F'],
    ['signs that turn the direction', '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069'],
    ['marks of direction', '\u200E\u200F\u061C'],
    ['soft hyphens', '\u00AD'],
    ['variation selectors', '\uFE00\uFE0E\uFE0F\u{E0100}\u{E01EF}'],
    ['letters that are blank', '\u115F\u1160\u3164\uFFA0\u2800'],
    [
      'invisible signs of mathematics, music and notes',
      '\u2061\u2064\u{1D159}\u{1D173}\uFFF9\uFFFB',
    ],
  ])('is taken out: %s', (_name, hidden) => {
    expect(visible(`be${hidden}fore${hidden}`)).toBe('before');
    expect(visible(hidden)).toBe('');
    expect(visible(`1${hidden}`)).toBe('1');
  });

  it('is taken out between and behind emoji too, where it would say something', () => {
    const [smile, heart] = ['\u{1F600}', '\u2764\uFE0F'];
    expect(visible(`${smile}\u200D${smile}\uFE0F\uFE0F${tagged('x')}`)).toBe(`${smile}${smile}`);
    expect(visible(`${heart}\uFE0F\u200D`)).toBe(heart);
    expect(visible(`\u{1F3F4}${tagged('secret')}\u{E007F}`)).toBe('\u{1F3F4}');
    expect(visible('1\uFE0F2\uFE0F')).toBe('12');
  });
});

describe('what a reader sees', () => {
  it.each([
    ['a skin tone', '\u{1F44D}\u{1F3FD}'],
    ['a flag', '\u{1F1F0}\u{1F1F7}'],
    ['the flag of Scotland', `\u{1F3F4}${tagged('gbsct')}\u{E007F}`],
    ['a family', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'],
    ['somebody who runs', '\u{1F3C3}\u{1F3FD}\u200D\u2640\uFE0F'],
    ['a rainbow flag', '\u{1F3F3}\uFE0F\u200D\u{1F308}'],
    ['a heart', '\u2764\uFE0F'],
    ['a key', '1\uFE0F\u20E3'],
  ])('stays whole: %s', (_name, emoji) => {
    expect(visible(`a${emoji}${emoji}\u200Bb`)).toBe(`a${emoji}${emoji}b`);
  });

  it('stays as it is: Korean in either form, accents, spaces and lines', () => {
    for (const text of [
      korean.composed,
      korean.decomposed,
      'Zoe\u0308, na\u00EFve\u00A0\u2013\t1\r\n2',
    ]) {
      expect(visible(text)).toBe(text);
      expect(visible(`\u200B${text}\u200B`)).toBe(text);
    }
  });

  it('is only asked of a text', () => {
    for (const value of [undefined, null, 7, ['a']]) expect(visible(value)).toBe(value);
  });
});

it('a long text made to be hard takes no time to speak of', () => {
  const text = '\u{1F469}\u200D\u{1F469}\u200D'.repeat(10_000);
  const before = performance.now();
  expect(visible(text)).toBe('\u{1F469}'.repeat(20_000));
  expect(performance.now() - before).toBeLessThan(2_000);
});
