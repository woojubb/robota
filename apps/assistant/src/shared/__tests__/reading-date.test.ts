import { expect, it } from 'vitest';
import { readingDate } from '../requested-site';

it.each([
  '2000\ub144 2\uc6d4 29\uc77c',
  '2000\ub1442\uc6d429\uc77c\uc774\uc57c',
  '\uc0dd\ub144\uc6d4\uc77c\uc740 2000\ub144 02\uc6d4 29\uc77c\uc785\ub2c8\ub2e4.',
  '2000-02-29',
  '2000. 2. 29.',
  '2000/2/29',
  'Date of birth: 2000-02-29',
])('recognizes a complete year-first calendar date in %s', (text) => {
  expect(readingDate(text)).toBe('2000-02-29');
});

it.each([
  '2001-02-29',
  '2000-13-01',
  '2000-02-30',
  '2000\ub144 0\uc6d4 10\uc77c',
  '02/29/2000',
  '2024.01/01',
  '2000\ub144 2\uc6d4 29\uc77c \uc544\ub2c8\uc57c',
  'Remind me on 2000-02-29',
  '2000-02-29; 2001-03-03',
  'https://example.test/2000-02-29',
  '2000\ub144 2\uc6d4 29\uc77c, \uc800\uc7a5\ud574\uc918',
])('does not guess a personal date from %s', (text) => {
  expect(readingDate(text)).toBeUndefined();
});
