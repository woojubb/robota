import { describe, expect, it } from 'vitest';

import type { IRepeat } from '../../../shared/contract';
import { nextTime, repeatDate } from '../repeat';

const dates = (repeat: IRepeat, start: string, count: number, from = start) => {
  const found: string[] = [];
  let next = from;
  for (let i = 0; i < count; i += 1) {
    const date = repeatDate(repeat, start, next);
    found.push(date);
    next = new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
  }
  return found;
};

describe('a repeat', () => {
  it('comes on the days it names, from its start on', () => {
    expect(dates({ every: 'day' }, '2026-12-30', 3)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ]);
    expect(dates({ every: 'weekday' }, '2026-12-18', 3)).toEqual([
      '2026-12-18',
      '2026-12-21',
      '2026-12-22',
    ]);
    expect(dates({ every: 'week', days: [1, 4] }, '2026-12-19', 3)).toEqual([
      '2026-12-21',
      '2026-12-24',
      '2026-12-28',
    ]);
    expect(dates({ every: 'week' }, '2026-12-19', 2)).toEqual(['2026-12-19', '2026-12-26']);
    expect(repeatDate({ every: 'day' }, '2027-02-01', '2026-12-19')).toBe('2027-02-01');
  });

  it('means the last day where a month is shorter, and goes back to its own day after it', () => {
    expect(dates({ every: 'month' }, '2027-01-31', 5)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
      '2027-05-31',
    ]);
    expect(dates({ every: 'month' }, '2026-12-15', 2, '2026-12-16')).toEqual([
      '2027-01-15',
      '2027-02-15',
    ]);
    expect(dates({ every: 'year' }, '2024-02-29', 5)).toEqual([
      '2024-02-29',
      '2025-02-28',
      '2026-02-28',
      '2027-02-28',
      '2028-02-29',
    ]);
    expect(repeatDate({ every: 'year' }, '1992-05-03', '2026-12-19')).toBe('2027-05-03');
  });
});

describe('the next time of a repeat', () => {
  const next = (after: string, time: string, zone: string, repeat: IRepeat = { every: 'day' }) =>
    new Date(nextTime(repeat, '2026-01-31', time, zone, Date.parse(after))).toISOString();

  it.each([
    ['a plain day', '2026-12-19T00:41:00Z', '09:00', 'Asia/Seoul', '2026-12-20T00:00:00.000Z'],
    ['later today', '2026-12-18T23:00:00Z', '09:00', 'Asia/Seoul', '2026-12-19T00:00:00.000Z'],
    ['exactly now', '2026-12-19T00:00:00Z', '09:00', 'Asia/Seoul', '2026-12-20T00:00:00.000Z'],
    ['a half hour', '2026-12-19T00:41:00Z', '09:00', 'Asia/Kolkata', '2026-12-19T03:30:00.000Z'],
    [
      'the day the clock goes forward: 23 hours later',
      '2026-03-07T14:00:00Z',
      '09:00',
      'America/New_York',
      '2026-03-08T13:00:00.000Z',
    ],
    [
      'the day the clock goes back: 25 hours later',
      '2026-10-31T13:00:00Z',
      '09:00',
      'America/New_York',
      '2026-11-01T14:00:00.000Z',
    ],
    [
      'an hour that is skipped',
      '2026-03-28T12:00:00Z',
      '02:30',
      'Europe/Berlin',
      '2026-03-29T01:30:00.000Z',
    ],
    [
      'the day after one that was skipped',
      '2026-03-29T01:30:00Z',
      '02:30',
      'Europe/Berlin',
      '2026-03-30T00:30:00.000Z',
    ],
    [
      'an hour that comes twice, the first time only',
      '2026-11-01T05:30:00Z',
      '01:30',
      'America/New_York',
      '2026-11-02T06:30:00.000Z',
    ],
    [
      'a clock that changes by half an hour',
      '2026-10-03T12:00:00Z',
      '09:00',
      'Australia/Lord_Howe',
      '2026-10-03T22:00:00.000Z',
    ],
  ])('is right on %s', (_name, after, time, zone, expected) => {
    expect(next(after, time, zone)).toBe(expected);
  });

  it('keeps the wall clock over the end of a month', () => {
    expect(next('2026-02-01T00:00:00Z', '09:00', 'Asia/Seoul', { every: 'month' })).toBe(
      '2026-02-28T00:00:00.000Z',
    );
  });
});
