import { describe, expect, it } from 'vitest';

import { privateKindIn } from '../withheld-words.js';
import korean from './__fixtures__/withheld-words.json';

const kind = (text: string) => privateKindIn(text, korean.withhold);

describe('what a run withholds from the web', () => {
  it.each(korean.names)('finds a withheld word in "%s"', (text) => {
    expect(kind(text)).toMatch(/word/);
  });

  it('finds one however it is spaced, cased or written', () => {
    for (const text of [
      'ann lee interview',
      'ANN LEE',
      'annlee blog',
      'Ann-Lee',
      'a n n l e e',
      'A.n.n L.e.e',
      'ann\u00a0lee',
      'ann\u00adlee',
      '\u{1d400}\u{1d427}\u{1d427} \u{1d40b}ee',
      'a\u0301nn lee',
      'Jose\u0301',
    ])
      expect(kind(text), text).toMatch(/word/);
  });

  it('does not join the ends of other words into one', () => {
    for (const text of ['Stan needs sleep', 'urban nursery', 'ann arbor', 'lee county'])
      expect(kind(text), text).toBeUndefined();
    expect(privateKindIn('silk improvements', ['Kim'])).toBeUndefined();
    expect(privateKindIn('k i m', ['Kim'])).toMatch(/word/);
  });

  it('ignores a word of one letter or of none, which would refuse everything', () => {
    expect(privateKindIn('a letter', ['a', '-', ' '])).toBeUndefined();
  });

  it('finds an email address', () => {
    for (const text of [
      'bob@mail.example.org',
      'who is bob.b+news@example.org?',
      'bob @ example.org',
      'bob@example . org',
      'bob\uff20example\uff0eorg',
      'bob\u200b@example.org',
    ])
      expect(kind(text), text).toMatch(/email/);
    for (const text of ['@robota news', 'npm left-pad@1.3.0', 'meet @ 5 pm', 'example.org'])
      expect(kind(text), text).toBeUndefined();
  });

  it.each(korean.phones)('finds a phone number in "%s"', (text) => {
    expect(kind(text)).toMatch(/phone/);
  });

  it('finds other phone numbers', () => {
    for (const text of [
      '+82 10-1234-5678',
      '+82 10 2012 1999',
      '(415) 555-0132',
      '555 0132',
      '5550132',
      '02-2019-2020',
      '02 2019 2020',
      '1012345678',
      '1012345678 won',
      '$1012345678',
      '01 99 12 34 56',
      '010/1234/5678',
      '010,1234,5678',
      '$010 1234 5678',
      '\u0660\u0661\u0660\u0661\u0662\u0663\u0664\u0665',
    ])
      expect(kind(text), text).toMatch(/phone/);
  });

  it.each(korean.passes)('lets "%s" pass', (text) => {
    expect(kind(text)).toBeUndefined();
  });

  it('lets years, dates, times and prices pass', () => {
    for (const text of [
      'events 2026',
      'seasons 2024-2025, 2025-2026',
      '2026-12-19',
      '2026/12/19 09:30',
      '19.12.2026',
      '20261219 weather',
      'top 10 2024 2025 films',
      '2026-02-01 2027',
      'laptop under $1,250,000.50',
      'flats $1,200,000 - $1,500,000',
      '1.250.000 \u20ac',
      '\u20ac 1 250 000',
      '$1500000',
      '1500000 won',
      '12,500,000 people',
    ])
      expect(kind(text), text).toBeUndefined();
  });

  it('answers soon, however the text is made', () => {
    const withhold = Array.from({ length: 600 }, (_, i) => 'ab'.repeat(30) + i);
    for (const text of [
      'ab '.repeat(85),
      '1 '.repeat(1_000),
      'a@a.'.repeat(500),
      'ab '.repeat(700),
      '1,111'.repeat(400),
    ]) {
      const start = performance.now();
      privateKindIn(text, withhold);
      expect(performance.now() - start, text.slice(0, 10)).toBeLessThan(1_000);
    }
  });
});
