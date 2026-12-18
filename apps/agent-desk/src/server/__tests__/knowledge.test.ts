import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  NO_WORD_MATCH,
  MAX_RESULT_CHARS,
  NOTHING_FOUND,
  search,
  splitPassages,
  terms,
  type IEntry,
} from '../knowledge';

const ko = JSON.parse(
  readFileSync(new URL('./__fixtures__/ko-shop.json', import.meta.url), 'utf8'),
) as {
  entries: { title: string; text: string }[];
  questions: { ask: string; title: string }[];
  unrelated: string[];
  filler: string[];
  particle: { ask: string; title: string; term: string; single: string };
};
const entry = (title: string, text: string, id = title): IEntry => ({ id, title, text });

const english: IEntry[] = [
  entry(
    'Refunds',
    'Bread can be refunded the same day. Refunds reach your card within five business days.',
  ),
  entry(
    'Opening hours',
    'We open from eight in the morning until eight in the evening. We are closed on Sundays.',
  ),
  entry(
    'Parking',
    'There is no parking in front of the shop, but the public car park across the street is close.',
  ),
];

function bigEnglish(): IEntry[] {
  const filler = Array.from(
    { length: 30 },
    (_, i) => `The ovens warm up slowly and the dough rests for a long time number ${i}.`,
  ).join(' ');
  const key: Record<string, string> = {
    Refunds:
      'Bread can be refunded the same day. Refunds reach your card within five business days.',
    'Opening hours': 'We are closed on Sundays and open from eight until eight on weekdays.',
    Parking:
      'There is no parking in front of the shop, but a public car park is across the street.',
    Delivery: 'Delivery covers three kilometres and costs two dollars.',
  };
  return Object.entries(key).map(([title, text]) =>
    entry(title, `${text}\n${filler}\n${filler}\n${filler}`),
  );
}

describe('passages', () => {
  it('cuts long text near the target at sentence ends and keeps short paragraphs whole', () => {
    const sentence = 'This sentence has a moderate length of its own. ';
    const text = sentence.repeat(60);
    const passages = splitPassages(text);
    expect(passages.length).toBeGreaterThan(3);
    for (const passage of passages) {
      expect(passage.length).toBeLessThanOrEqual(700);
      expect(passage.endsWith('.')).toBe(true);
    }
    expect(splitPassages('One.\n\nTwo.')).toEqual(['One.\nTwo.']);
  });

  it('breaks a run with no spaces at the target', () => {
    expect(splitPassages('x'.repeat(1_500)).map((p) => p.length)).toEqual([700, 700, 100]);
  });
});

describe('terms', () => {
  it('uses words for spaced scripts and character pairs for Hangul', () => {
    expect(terms('The Refunds, refunded')).toEqual(['refund', 'refunded']);
    expect(terms(ko.questions[0]?.ask ?? '')).toContain(ko.particle.term);
    expect(terms(ko.particle.single)).toEqual([ko.particle.single]);
  });
});

describe('search over a small knowledge', () => {
  it('puts the best match first and reads everything', () => {
    const result = search(english, 'how many days for a refund');
    expect(result.hits[0]?.title).toBe('Refunds');
    expect(result.text.startsWith('[Refunds]')).toBe(true);
    expect(result.text).toContain('[Parking]');
  });

  it('reports only the matching titles but still carries all the knowledge', () => {
    const result = search(english, 'parking please');
    expect(result.hits.map((hit) => hit.title)).toEqual(['Parking']);
    expect(result.text).toContain('[Opening hours]');
  });

  it('says nothing matched by words and still carries everything', () => {
    const result = search(english, 'when do you shut');
    expect(result.hits).toEqual([]);
    expect(result.text.startsWith(NO_WORD_MATCH)).toBe(true);
    expect(result.text).toContain('[Opening hours]');
    expect(result.text).toContain('[Refunds]');
  });

  it('is deterministic', () => {
    expect(search(english, 'refund days')).toEqual(search(english, 'refund days'));
  });

  it('answers an empty knowledge plainly', () => {
    expect(search([], 'anything').text).toBe(NOTHING_FOUND);
  });
});

describe('search over a knowledge larger than the cap', () => {
  const big = bigEnglish();
  it('returns the best passages for a question, capped', () => {
    for (const [question, title] of [
      ['are you open on sunday', 'Opening hours'],
      ['where can I park', 'Parking'],
      ['how much is delivery', 'Delivery'],
      ['refund days', 'Refunds'],
    ] as const) {
      const result = search(big, question);
      expect(result.hits.map((hit) => hit.title)).toContain(title);
      expect(result.hits.length).toBeLessThanOrEqual(5);
      expect(result.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    }
  });

  it('finds nothing for words found nowhere', () => {
    const result = search(big, 'zeppelin hangar');
    expect(result.hits).toEqual([]);
    expect(result.text).toBe(NOTHING_FOUND);
  });
});

describe('Korean', () => {
  const small = ko.entries.map((e) => entry(e.title, e.text));

  it('reads the whole small shop for every question and ranks the right entry first', () => {
    for (const { ask, title } of ko.questions) {
      const result = search(small, ask);
      expect(result.hits[0]?.title, ask).toBe(title);
      expect(result.text.startsWith(`[${title}]`), ask).toBe(true);
      for (const e of small) expect(result.text, ask).toContain(`[${e.title}]`);
    }
  });

  it('matches a noun with a particle attached', () => {
    const result = search(small, ko.particle.ask);
    expect(result.hits[0]?.title).toBe(ko.particle.title);
  });

  it('carries everything when no word matches', () => {
    const result = search(small, ko.unrelated[0] ?? '');
    expect(result.hits).toEqual([]);
    expect(result.text.startsWith(NO_WORD_MATCH)).toBe(true);
  });

  it('finds the right entry among several of thousands of characters', () => {
    const filler = ko.filler.join(' ');
    const large = ko.entries.map((e) => entry(e.title, `${e.text}\n${`${filler}\n`.repeat(12)}`));
    expect(large.reduce((sum, e) => sum + e.text.length, 0)).toBeGreaterThan(MAX_RESULT_CHARS * 2);
    for (const { ask, title } of ko.questions) {
      const result = search(large, ask);
      expect(
        result.hits.map((hit) => hit.title),
        ask,
      ).toContain(title);
      expect(result.hits.length).toBeLessThanOrEqual(5);
      expect(result.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    }
  });
});
