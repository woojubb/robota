import { describe, expect, it } from 'vitest';

import { offerText } from './offer.js';

describe('what the console offers', () => {
  it('states the limits the server is set to, whatever they are', () => {
    const limits = {
      projects: 3,
      runs: 1,
      projectUnits: 20_000,
      accountUnits: 40_000,
      accountRuns: 50,
    };
    const text = offerText(limits);
    expect(text).toContain('up to 3 projects');
    expect(text).toContain('one agent at a time');
    expect(text).toContain('20,000 tokens a day');
    expect(text).toContain('together up to 40,000 tokens and 50 runs');
    const other = offerText({
      projects: 5,
      runs: 2,
      projectUnits: 7_000,
      accountUnits: 9_500,
      accountRuns: 80,
    });
    expect(other).toContain('up to 5 projects');
    expect(other).toContain('2 agents at a time');
    expect(other).toContain('7,000 tokens a day');
    expect(other).toContain('together up to 9,500 tokens and 80 runs');
    expect(other).not.toMatch(/20,000|40,000|3 projects/);
  });
});
