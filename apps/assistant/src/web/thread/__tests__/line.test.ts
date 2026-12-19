import { describe, expect, it } from 'vitest';

import { item } from '../../app/__tests__/person';
import type { IUnsent } from '../../app/outbox';
import { nextDay } from '../../app/times';
import { asksPerson, daysOf, whenWords } from '../line';

const zone = 'Asia/Seoul';
const at = (pos: number, time: string) => item(pos, { at: new Date(time).toISOString() });

describe('the line of time', () => {
  it('begins a new day where the person has midnight, and shows a minute once', () => {
    const days = daysOf(
      [
        at(1, '2026-12-19T23:58:00+09:00'),
        at(2, '2026-12-20T00:01:10+09:00'),
        at(3, '2026-12-20T00:01:50+09:00'),
      ],
      [],
      zone,
    );
    expect(days.map(({ date }) => date)).toEqual(['2026-12-19', '2026-12-20']);
    expect(days[1]?.lines.map(({ time, again }) => [time, again])).toEqual([
      ['0:01', false],
      ['0:01', true],
    ]);
  });

  it('puts words on their way at the end', () => {
    const unsent: IUnsent = {
      id: 'u',
      text: 'a',
      at: '2026-12-19T15:30:00.000Z',
      state: 'sending',
    };
    const days = daysOf([at(1, '2026-12-19T23:58:00+09:00')], [unsent], zone);
    expect(days[1]?.lines[0]).toMatchObject({ key: 'u', unsent });
  });

  it('marks what the person has to answer, until it is answered', () => {
    const action = { id: 'a', kind: 'letter', createdAt: '', expiresAt: '' } as const;
    const waiting = item(1, {
      cards: [{ kind: 'action', action: { ...action, state: 'waiting' } }],
    });
    const done = item(1, { cards: [{ kind: 'action', action: { ...action, state: 'done' } }] });
    const entry = { id: 'e', kind: 'remind', title: 'a', state: 'open', updatedAt: '' } as const;
    const told = item(1, {
      cards: [{ kind: 'entry', entry, occurrence: 'o', answers: ['done', 'hour'] }],
    });
    const answered = item(1, { cards: [{ kind: 'entry', entry, occurrence: 'o', answers: [] }] });
    expect([waiting, done, told, answered, item(1)].map(asksPerson)).toEqual([
      true,
      false,
      true,
      false,
      false,
    ]);
  });

  it('names a coming time the way one speaks of it', () => {
    const now = Date.parse('2026-12-19T10:00:00+09:00');
    const say = (time: string) =>
      whenWords(time, now, zone, 'en', { today: 'today', tomorrow: 'tomorrow' });
    expect(say('2026-12-19T21:00:00+09:00')).toBe('today 21:00');
    expect(say('2026-12-20T09:00:00+09:00')).toBe('tomorrow 9:00');
    expect(say('2026-12-24T19:00:00+09:00')).toBe('Thursday 19:00');
    expect(say('2026-12-31T10:00:00+09:00')).toBe('December 31 10:00');
  });

  it('knows when the amounts of the day are fresh again', () => {
    expect(nextDay(Date.parse('2026-12-19T10:00:00+09:00'))).toBe('2026-12-20T00:00:00.000Z');
  });
});
