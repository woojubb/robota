import { expect, it } from 'vitest';
import { readingBirthInput, readingDate, readingRange } from '../requested-site';

it.each([
  ['2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 5\ubd84', 6, '11:30–13:29'],
  ['2000\ub144 2\uc6d4 29\uc77c \uc624\ud6c4 1\uc2dc 30\ubd84', 7, '13:30–15:29'],
  ['2000\ub144 2\uc6d4 29\uc77c\uc0dd \ubc24 11\uc2dc 45\ubd84', 0, '23:30–01:29'],
  ['\uc591\ub825 2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 5\ubd84', 6, '11:30–13:29'],
  [
    '2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 5\ubd84\uc5d0 \ud0dc\uc5b4\ub0ac\uc5b4',
    6,
    '11:30–13:29',
  ],
  ['2000-02-29 1:05 PM', 6, '11:30–13:29'],
  ['2000-02-29 23:29', 11, '21:30–23:29'],
  ['2000-02-29 23:30', 0, '23:30–01:29'],
  ['2000-02-29 01:29', 0, '23:30–01:29'],
  ['2000-02-29 01:30', 1, '01:30–03:29'],
  ['2000\ub1442\uc6d429\uc77c\uc0dd \uc624\uc804 12\uc2dc', 0, '23:30–01:29'],
  ['2000\ub1442\uc6d429\uc77c\uc0dd \uc624\ud6c4 12\uc2dc', 6, '11:30–13:29'],
  ['2000\ub144 2\uc6d4 29\uc77c\uc0dd 14\uc2dc 10\ubd84', 7, '13:30–15:29'],
] as const)(
  'derives the displayed range without retaining an exact time for %s',
  (text, slot, span) => {
    expect(readingBirthInput(text)).toEqual({ date: '2000-02-29', slot });
    expect(readingRange(slot)).toBe(span);
  },
);

it.each([
  '2000-02-2901:05',
  '\uc74c\ub825 2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 5\ubd84',
  '2000\ub144 2\uc6d4 29\uc77c \uc74c\ub825 \uc624\ud6c4 1\uc2dc 5\ubd84',
  '2000-02-29 24:00',
  '2000-02-29 09:70',
  '2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 14\uc2dc 50\ubd84',
  '2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 0\uc2dc 30\ubd84',
  '2001\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 5\ubd84',
  '2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\uc804 1\uc2dc 500\ubd84',
])('withholds malformed birth replies without choosing an older value for %s', (text) => {
  expect(readingBirthInput(text)).toBeNull();
});

it.each([
  '2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 5\ubd84. \ub0b4\uc77c \uc54c\ub78c\ub3c4 \ub9de\ucdb0 \uc918',
  '\uc74c\ub825 2000\ub144 2\uc6d4 29\uc77c\uc758 \uc591\ub825 \ub0a0\uc9dc\ub294?',
  '2000-02-29 12:45 send me an email',
  '2000\ub144 2\uc6d4 29\uc77c \uc624\ud6c4 3\uc2dc \uc57d\uc18d',
])('does not consume other requests as a form choice for %s', (text) => {
  expect(readingBirthInput(text)).toBeUndefined();
});

it.each([
  '2000\ub144 2\uc6d4 29\uc77c',
  '2000\ub1442\uc6d429\uc77c\uc774\uc57c',
  '\uc0dd\ub144\uc6d4\uc77c\uc740 2000\ub144 02\uc6d4 29\uc77c\uc785\ub2c8\ub2e4.',
  '2000-02-29',
  '2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 5\ubd84',
  '2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 30\ubd84 \uc5ec\uc131',
  '2000\ub144 2\uc6d4 29\uc77c\uc0dd',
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
