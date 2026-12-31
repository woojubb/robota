import { describe, expect, it } from 'vitest';
import { createAgentProfileKind } from '../agent-profile.js';
import { fortune } from '../daily-tools.js';

describe('daily tool profiles', () => {
  it('rejects arbitrary endpoints, credentials and untyped switches', () => {
    const kind = createAgentProfileKind();
    expect(() => kind.normalize({}, { token: 'private' })).toThrow();
    expect(() => kind.normalize({ url: 'https://example.com' }, undefined)).toThrow();
    expect(() => kind.normalize({ dailyFortune: 'true' }, undefined)).toThrow();
    expect(kind.normalize({ dailyFortune: true }, undefined)).toEqual({
      config: { dailyFortune: true },
    });
  });
  it('keeps one reading per local date and sign without birth data', () => {
    const now = new Date('2026-04-04T15:01:00Z');
    const reading = fortune({ animal: 'dragon' }, 'Asia/Seoul', now);
    expect(JSON.parse(reading.text)).toMatchObject({
      date: '2026-04-05',
      animal: 'dragon',
      forEntertainmentOnly: true,
      love: expect.stringMatching(/\S/u),
    });
    expect(fortune({ animal: 'dragon' }, 'Asia/Seoul', new Date('2026-04-05T12:00Z'))).toEqual(
      reading,
    );
    expect(fortune({}, 'America/New_York', now).text).toContain('2026-04-04');
    expect(fortune({ animal: 'other' }, 'UTC', now).isError).toBe(true);
  });
  it('includes a relationship reading without asking for an animal or changing the daily picks', () => {
    const now = new Date('2026-12-31T03:00:00Z');
    expect(JSON.parse(fortune({}, 'Asia/Seoul', now).text)).toMatchObject({
      forEntertainmentOnly: true,
      love: expect.stringMatching(/\S/u),
      luckyColor: 'indigo',
      luckyNumber: 63,
    });
    expect(fortune({ birth: 'private' }, 'Asia/Seoul', now).isError).toBe(true);
  });
});
