import { describe, expect, it } from 'vitest';

import { privateKindIn } from '../contract/withheld-words.js';
import korean from './__fixtures__/withheld-words.json';

const kind = (text: string) => privateKindIn(text, korean.withhold);

/** Texts in which one withheld word is found, and texts it stands nowhere in. */
function judges(word: string, { found, passes }: { found: string[]; passes: string[] }): void {
  for (const text of found) expect(privateKindIn(text, [word]), text).toMatch(/word/);
  for (const text of passes) expect(privateKindIn(text, [word]), text).toBeUndefined();
}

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

  it('finds a word of a script with spaces only as a whole word', () => {
    for (const [word, whole, inside] of [
      [
        'Kim',
        ['kim', 'KIM news', "kim's shop", 'kim2', '(Kim)', 'k.i.m'],
        ['kimchi', 'akim', 'a kimono'],
      ],
      ['Lee', ['lee', 'bruce-lee', 'lee_2'], ['sleep', 'leeway', 'fleece', 's leep']],
      ['Eric', ['eric', 'Eric\u2019s', '\u00c9ric'], ['america', 'generic', 'erica']],
      [
        'Anna',
        ['ANNA-Smith', '\uff21\uff4e\uff4e\uff41', 'a n n a'],
        ['joanna', 'annas', 'an nature'],
      ],
      ['Ann Lee', ['ann lee', 'annlee', 'ann-lee'], ['joann lee', 'ann leeds', 'annleeds']],
      [
        '\u0410\u043d\u043d\u0430',
        ['\u0430\u043d\u043d\u0430 k'],
        ['\u0436\u0430\u043d\u043d\u0430'],
      ],
      [
        '\u0386\u03bd\u03bd\u03b1',
        ['\u03b1\u03bd\u03bd\u03b1'],
        ['\u03b9\u03c9\u03b1\u03bd\u03bd\u03b1'],
      ],
    ] as const) {
      for (const text of whole) expect(privateKindIn(text, [word]), text).toMatch(/word/);
      for (const text of inside) expect(privateKindIn(text, [word]), text).toBeUndefined();
    }
  });

  it('finds a number only as a whole number', () => {
    judges('77', {
      found: ['77', 'no 77.', '77b', '\uff17\uff17', '77,3rd floor', '77, 78', '77,78', '10.77.1'],
      passes: ['1977', '770', '1,077', '77,300', '77.5', '2.77', '7.7', '7 7', '1,077,300'],
    });
    judges('1988', {
      found: [
        ...['1988', 'born 1988-05', '1,988', '1988.05.12', '12.05.1988', '1988,1990', '1990,1988'],
        ...['1988.05', '05.1988', '1988,300', '1988.'],
      ],
      passes: ['19880', '19.88', '19 88', '1988.5', '11,988', '1,988,000'],
    });
  });

  it('finds an address, whatever stands behind its number', () => {
    judges('Main Street 77', {
      found: [
        'main street 77,3rd floor',
        'main street 77.5',
        'main street 77,300',
        'main-street-77',
      ],
      passes: ['main street 770', 'main street 7'],
    });
  });

  it('finds a long number however it is grouped', () => {
    judges('19880512', {
      found: ['19880512', '1988-05-12', '1988. 05. 12', '1988/05/12'],
      passes: ['1988-05-13'],
    });
    // A longer number is another one, which looks like a phone number.
    for (const text of ['219880512', '1988-05-123'])
      expect(privateKindIn(text, ['19880512']), text).toMatch(/phone/);
  });

  it('takes a character nobody sees for nothing and for a break', () => {
    for (const hidden of ['\u200b', '\u00ad', '\u2060', '\u200d', '\ufeff']) {
      judges('Anna', {
        found: ['hello|anna', 'an|na', 'anna|smith', 'x|an|na|smith', 'a|n|n|a'].map((text) =>
          text.replaceAll('|', hidden),
        ),
        passes: [`joan${hidden}nah`],
      });
      judges('1988', {
        found: [`born${hidden}1988`, `19${hidden}88`, `7${hidden}19${hidden}88${hidden}5`],
        passes: [`19${hidden}89`],
      });
    }
  });

  it('does not make a name of the words around it', () => {
    judges('Isa', {
      found: ['isa', 'i s a', 'i.s.a'],
      passes: ['what is a mortgage', 'is-a', 'i sa'],
    });
    judges('Ina', { found: ['i n a', 'I.N.A.'], passes: ['museum in a small town', 'i na'] });
    // A name of several parts is found however they are put together.
    judges('Isa Bell', {
      found: ['isa bell', 'isa-bell', 'isabell', 'i s a b e l l', 'isa, bell'],
      passes: ['isa sells', 'visa bell'],
    });
  });

  it('finds a word of Hebrew or Arabic with a short one joined to its front', () => {
    judges('\u05d3\u05e0\u05d4', {
      found: ['\u05dc\u05d3\u05e0\u05d4', '\u05d3\u05e0\u05d4'],
      passes: [],
    });
    judges('\u0633\u0644\u0645\u0649', { found: ['\u0648\u0633\u0644\u0645\u0649'], passes: [] });
  });

  it('finds two withheld words written as one', () => {
    const both = ['Anna', 'Smith'];
    for (const text of ['annasmith', 'smithanna', '#SmithAnna'])
      expect(privateKindIn(text, both), text).toMatch(/word/);
    for (const text of ['annasmith', 'joannasmith'])
      expect(privateKindIn(text, ['Anna']), text).toBeUndefined();
  });

  it.each(korean.wholeWords as [string, string, boolean][])(
    'judges "%s" in "%s" by its script: %s',
    (word, text, isFound) => {
      const found = privateKindIn(text, [word]);
      if (isFound) expect(found).toMatch(/word/);
      else expect(found).toBeUndefined();
    },
  );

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

  it('judges a long text, however it is made', () => {
    const withhold = Array.from({ length: 600 }, (_, i) => 'ab'.repeat(30) + i);
    const phone = 'a phone number, or digits that look like one';
    for (const [unit, found] of [
      ['ab ', undefined],
      ['1 ', phone],
      ['a@a.', undefined],
      ['1,111', phone],
    ] as const) {
      // So long that work growing with the square of the text would outlast the test itself.
      const text = unit.repeat(Math.ceil(1_000_000 / unit.length));
      expect(privateKindIn(text, withhold), unit).toBe(found);
    }
  });
});
