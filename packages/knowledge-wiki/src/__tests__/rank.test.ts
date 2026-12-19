import { describe, expect, it } from 'vitest';

import { probes, rankByPairs, rankByWords, sharesTerm } from '../index.js';
import korean from './__fixtures__/korean.json';

const facts = korean.facts.map(([title = '', text = '']) => ({ title, text }));
const firstOf = (rank: typeof rankByPairs, query: string) => rank(facts, query)[0]?.thing.title;

describe('ranking by pairs of characters', () => {
  it.each(korean.questions)('finds for "%s" what is kept about "%s"', (question, title) => {
    expect(firstOf(rankByPairs, question)).toBe(title);
  });

  it('finds words of spaced scripts whatever their ending', () => {
    const things = ['Drinks tea', 'Has two berries', 'Is a runner'].map((text) => ({
      title: '',
      text,
    }));
    expect(rankByPairs(things, 'which berry?').map(({ thing }) => thing.text)).toEqual([
      'Has two berries',
    ]);
  });

  it('finds nothing where nothing is shared', () => {
    expect(rankByPairs(facts, 'astronomy')).toEqual([]);
    expect(rankByPairs([], 'tea')).toEqual([]);
  });
});

describe('ranking by words', () => {
  it('counts the whole words a thing holds and keeps the order of equals', () => {
    const things = [
      { title: 'A', text: 'green tea' },
      { title: 'B', text: 'tea' },
      { title: 'C', text: 'green tea' },
      { title: 'D', text: 'teapot' },
    ];
    expect(
      rankByWords(things, 'Green tea').map(({ thing, score }) => [thing.title, score]),
    ).toEqual([
      ['A', 2],
      ['C', 2],
      ['B', 1],
    ]);
  });
});

describe('two texts', () => {
  it('speak of the same when they share a word, whatever its ending, and not for an ending alone', () => {
    const [coffee = [], , , work = []] = korean.facts;
    expect(sharesTerm(coffee[1] ?? '', korean.questions[0]?.[0] ?? '')).toBe(true);
    expect(sharesTerm(coffee[1] ?? '', work[1] ?? '')).toBe(false);
    expect(sharesTerm('Likes the parties', 'a party')).toBe(true);
    expect(sharesTerm('Likes the sea', 'Likely the end')).toBe(false);
  });
});

describe('what a text has to contain to be worth ranking', () => {
  it('is in the text however the word of the query is written', () => {
    for (const [query, text] of [
      ['cookies', 'one cookie'],
      ['party', 'two parties'],
      ['parties', 'a party'],
      ['Refunds', 'a refund'],
      ['boxes', 'the box'],
    ] as const)
      expect(
        probes(query).some((probe) => text.includes(probe)),
        query,
      ).toBe(true);
  });

  it.each(korean.probes)('is the noun in "%s", of one syllable too: %s', (query, noun) => {
    expect(probes(query)).toContain(noun);
  });

  it('leaves out endings every statement has, unless there is nothing else, and begins with what says most', () => {
    const [question = ''] = korean.questions[4] ?? [];
    expect(probes(question)).not.toContain(korean.onlyEndings.slice(0, 2));
    expect(probes(korean.onlyEndings).length).toBeGreaterThan(0);
    const lengths = probes(korean.questions[13]?.[0] ?? '').map(({ length }) => length);
    expect(lengths).toEqual([...lengths].sort((a, b) => b - a));
  });
});
