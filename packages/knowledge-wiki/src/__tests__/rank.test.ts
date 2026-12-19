import { describe, expect, it } from 'vitest';

import { rankByPairs, rankByWords, searchTerms } from '../index.js';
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

describe('what a query looks for', () => {
  it('leaves out endings every statement has, unless there is nothing else', () => {
    const [question = ''] = korean.questions[4] ?? [];
    expect(searchTerms(question)).not.toContain(korean.onlyEndings.slice(0, 2));
    expect(searchTerms(korean.onlyEndings).length).toBeGreaterThan(0);
  });
});
