import { readFileSync } from 'node:fs';

import { hostedDirectory } from '../hosted.js';
import { describe, expect, it } from 'vitest';

import { hostedLimits } from '../../cloudflare/limits.js';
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
      projectUnits: 200_000,
      accountUnits: 200_000,
      accountRuns: 100,
      keptDays: 30,
    });
    expect(JSON.stringify(offer)).not.toMatch(/\$|USD|dollar/iu);
    // One project may use the whole of it, so there is no smaller amount to tell.
    expect(JSON.stringify(offer)).not.toContain('in one project');
    expect(offer.text).toContain('refused before anything starts');
    expect(offer.text).toContain('00:00 UTC');
    expect(offer.text).toContain('tell us');
  });

  it('is what the public guide says too', () => {
    const file = new URL('../../../../content/guide/hosted-platform.md', import.meta.url);
    const guide = readFileSync(file, 'utf8').replace(/\s+/gu, ' ');
    const { accountDailyUnits, accountDailyRuns } = hostedLimits({});
    const amount = (value: number) => value.toLocaleString('en-US');
    expect(guide).toContain(
      `An account may have ${hostedDirectory.maxProjectsPerAccount} projects, use ${amount(accountDailyUnits)} tokens a day for each capability and start ${amount(accountDailyRuns)} runs a day`,
    );
    expect(guide).toContain(
      `${hostedDirectory.memberLimits.maxConcurrentRuns} run at a time in each project`,
    );
  });
});
