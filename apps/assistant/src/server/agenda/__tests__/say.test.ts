import { describe, expect, it } from 'vitest';

import ko from '../../messages/reminders/ko.json';
import { voices } from '../../messages/reminders';
import { sayDay } from '../day';
import { sayNotLooked, sayReminder, sayTime, type TListener } from '../say';
import korean from './__fixtures__/korean.json';

const [papers = '', yoga = '', birthday = '', pills = ''] = korean.titles;
const at = (moment: string) => Date.parse(`${moment}:00+09:00`);

describe.each(['polite', 'casual'] as const)('a reminder in %s Korean', (speech) => {
  const listener: TListener = { locale: 'ko', zone: 'Asia/Seoul', speech };
  const say = (title: string, due: string, event = due, now = due, again = false) =>
    sayReminder({ title, dueAt: at(due), eventAt: at(event), again }, at(now), listener);
  const words = korean[speech];

  it('is a whole sentence for every way it can come', () => {
    expect(say(papers, '2026-12-20T09:00')).toBe(words.due);
    expect(say(birthday, '2026-12-20T13:30')).toBe(words.dueHalf);
    expect(say(yoga, '2026-12-20T10:10', '2026-12-20T10:10', '2026-12-20T10:10', true)).toBe(
      words.again,
    );
    expect(say(yoga, '2026-12-20T14:00', '2026-12-20T15:00')).toBe(words.soon);
    expect(say(yoga, '2026-12-20T11:50', '2026-12-20T12:00')).toBe(words.soonMinutes);
    expect(say(yoga, '2026-12-20T23:00', '2026-12-21T00:30')).toBe(words.soonMixed);
    expect(say(yoga, '2026-12-19T15:00', '2026-12-20T15:00')).toBe(words.ahead);
    expect(say(pills, '2026-12-17T09:00', '2026-12-17T09:00', '2026-12-19T09:00')).toBe(words.late);
    expect(say(yoga, '2026-12-19T14:00', '2026-12-19T15:00', '2026-12-20T09:00')).toBe(words.over);
    expect(sayNotLooked(yoga, listener)).toBe(words.notLooked);
  });

  it('never has a particle that would depend on how the title ends', () => {
    for (const [name, sentence] of Object.entries(voices.ko[speech])) {
      const after = sentence.split('{title}')[1];
      if (after === undefined) continue;
      expect([name, after.slice(0, 1)]).toEqual([name, ',']);
    }
  });
});

describe('the words', () => {
  it('name an hour the way people do', () => {
    expect(
      ['00:00', '00:05', '09:00', '12:00', '12:30', '21:07'].map((time) => sayTime(time, 'en')),
    ).toEqual(['midnight', '12:05 a.m.', '9 a.m.', 'noon', '12:30 p.m.', '9:07 p.m.']);
  });

  it('are the same ones for both ways of speaking, without exclamation marks', () => {
    expect(Object.keys(ko.casual)).toEqual(Object.keys(ko.polite));
    expect(JSON.stringify(voices)).not.toContain('!');
  });
});

describe("the app's own list of a day", () => {
  const listener: TListener = { locale: 'ko', zone: 'Asia/Seoul', speech: 'polite' };
  const entry = (title: string, moment?: string) => ({
    id: title,
    kind: 'remind' as const,
    title,
    state: 'open' as const,
    updatedAt: '',
    ...(moment ? { at: new Date(at(moment)).toISOString() } : {}),
  });

  it('has the entries, at most three todos that are overdue, and what waits for an answer', () => {
    const day = {
      entries: [entry(papers, '2026-12-20T09:00'), entry(yoga)],
      overdue: korean.overdue.map((title) => entry(title)),
      waiting: 2,
    };
    expect(sayDay(day, at('2026-12-20T08:00'), listener)).toBe(korean.day);
  });

  it('says that nothing is set', () => {
    expect(sayDay({ entries: [], overdue: [], waiting: 0 }, at('2026-12-20T08:00'), listener)).toBe(
      korean.freeDay,
    );
  });
});
