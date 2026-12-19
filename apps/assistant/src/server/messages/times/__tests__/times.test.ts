import { describe, expect, it } from 'vitest';

import agent from '../../agent/ko.json';
import { sayMoment, sayNear, sayTime } from '..';
import ko from '../ko.json';
import korean from './__fixtures__/korean.json';

describe('a time in a sentence', () => {
  it.each(Object.entries(korean.times))('is said as people say %s in Korean', (time, said) => {
    expect(sayTime(time, 'ko')).toBe(said);
  });

  it('is said as people say it in English', () => {
    const times = ['00:00', '00:05', '09:00', '12:00', '12:30', '19:30', '21:07'];
    expect(times.map((time) => sayTime(time, 'en'))).toEqual([
      ...['midnight', '12:05 a.m.', '9 a.m.', 'noon', '12:30 p.m.', '7:30 p.m.', '9:07 p.m.'],
    ]);
  });

  it("has its day with it when that is not today, by the person's own clock", () => {
    const at = Date.parse('2026-12-20T10:30:00Z');
    const seoul = { zone: 'Asia/Seoul', locale: 'ko' } as const;
    expect(sayMoment(at, seoul)).toBe(korean.moment);
    expect(sayNear(at, at - 3_600_000, seoul)).toBe(korean.times['19:30']);
    expect(sayNear(at, at + 86_400_000, seoul)).toBe(korean.moment);
    expect(sayMoment(at, { zone: 'UTC', locale: 'en' })).toBe('Sunday, December 20 at 10:30 a.m.');
  });

  it('is said the same way by the assistant, who is told every part of the day', () => {
    for (const { rules } of Object.values(agent.speech))
      for (const { name } of ko.parts) expect(rules.join('\n')).toContain(`"${name} `);
  });
});
