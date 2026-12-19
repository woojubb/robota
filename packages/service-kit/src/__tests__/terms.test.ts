import { describe, expect, it } from 'vitest';

import { terms } from '../terms.js';
import korean from './__fixtures__/korean.json';

const [pairs, pairsOf] = korean.pairs as [string, string[]];
const [alone, aloneOf] = korean.alone as [string, string[]];
const [attached = '', particle = ''] = korean.particle;

describe('the terms of a text', () => {
  it('are stems of words, without those that say nothing', () => {
    expect(terms('The Refunds, refunded')).toEqual(['refund', 'refunded']);
    expect(new Set(terms('party parties'))).toEqual(new Set(['party']));
    expect(new Set(terms('cookie cookies Movie movies'))).toEqual(new Set(['cooky', 'movy']));
    expect(terms('a tie, two pies')).toEqual(['tie', 'two', 'pie']);
  });

  it('are pairs of characters where words are written with their endings', () => {
    expect(terms(pairs)).toEqual(pairsOf);
    expect(terms(alone)).toEqual(aloneOf);
  });

  it.each(korean.mixed)('hold a word or a number in "%s" as it stands alone: %s', (text, word) => {
    expect(terms(text)).toContain(word);
    expect(terms(word)).toEqual([word]);
  });

  it.each(korean.across)('still hold in "%s" what says more together: %s', (text, pair) => {
    expect(terms(text)).toContain(pair);
  });

  it('do not hold a particle alone, which every noun could have', () => {
    expect(terms(attached)).not.toContain(particle);
  });
});
