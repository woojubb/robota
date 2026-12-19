import { describe, expect, it } from 'vitest';

import { offerOf } from './offer.js';

describe('what the console offers', () => {
  it('states the limits the server is set to, whatever they are', () => {
    const offer = offerOf({
      projects: 5,
      runs: 2,
      projectUnits: 7_000,
      accountUnits: 9_500,
      accountRuns: 80,
      keptDays: 12,
    });
    const values = Object.fromEntries(offer.items.map(({ label, value }) => [label, value]));
    expect(values).toEqual({
      Projects: '5',
      'Runs a day': '80',
      'Tokens a day': '9,500',
      'Runs at a time': '2',
      'Finished runs kept': '12 days',
    });
    expect(offer.items.find(({ label }) => label === 'Tokens a day')?.note).toContain(
      'up to 7,000 in one project',
    );
  });

  it('names no amount of money, and says what happens at a limit and whom to ask for more', () => {
    const offer = offerOf({
      projects: 3,
      runs: 1,
      projectUnits: 20_000,
      accountUnits: 40_000,
      accountRuns: 50,
      keptDays: 30,
    });
    expect(JSON.stringify(offer)).not.toMatch(/\$|USD|dollar/iu);
    expect(offer.text).toContain('refused before anything starts');
    expect(offer.text).toContain('00:00 UTC');
    expect(offer.text).toContain('tell us');
  });
});
