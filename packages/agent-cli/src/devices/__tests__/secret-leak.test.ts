import { describe, expect, it } from 'vitest';

import { leakedIn, phraseFragments } from './secret-leak.js';

describe('secret leak matching', () => {
  it('finds a phrase fragment only as a complete sequence', () => {
    expect(leakedIn('The operator typed SING CAT.', ['sing cat'])).toEqual(['sing cat']);
    expect(leakedIn('The record has a missing category.', ['sing cat'])).toEqual([]);
  });

  it('takes no two ordinary words of a phrase for the phrase', () => {
    const fragments = phraseFragments(['amber', 'exact', 'match', 'river'], 'quiet harbor');
    expect(leakedIn('Replaces one exact match in a file.', fragments)).toEqual([]);
    for (const leak of [
      'amber exact match river',
      'it began with Amber Exact Match',
      'exact match river',
      'amberexactmatchriver',
      ' 3. match',
      'quiet harbor',
    ]) {
      expect(leakedIn(leak, fragments), leak).not.toEqual([]);
    }
  });
});
