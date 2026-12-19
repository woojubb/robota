import { describe, expect, it } from 'vitest';

import { quietUntil } from '../quiet.js';

const NIGHT = { from: '23:00', to: '08:00' };
const until = (moment: string, zone: string, window = NIGHT) => {
  const end = quietUntil(window, Date.parse(moment), zone);
  return end === undefined ? undefined : new Date(end).toISOString();
};

describe('quiet hours', () => {
  it('hold from their beginning up to their end, over midnight', () => {
    expect(until('2026-12-19T13:59:59Z', 'Asia/Seoul')).toBeUndefined();
    expect(until('2026-12-19T14:00:00Z', 'Asia/Seoul')).toBe('2026-12-19T23:00:00.000Z');
    expect(until('2026-12-19T15:00:00Z', 'Asia/Seoul')).toBe('2026-12-19T23:00:00.000Z');
    expect(until('2026-12-19T22:59:59Z', 'Asia/Seoul')).toBe('2026-12-19T23:00:00.000Z');
    expect(until('2026-12-19T23:00:00Z', 'Asia/Seoul')).toBeUndefined();
  });

  it('are those of the zone that is asked for, whatever the moment is elsewhere', () => {
    const moment = '2026-12-19T15:00:00Z';
    expect(until(moment, 'Europe/Berlin')).toBeUndefined();
    expect(until(moment, 'America/Los_Angeles')).toBe('2026-12-19T16:00:00.000Z');
  });

  it('may lie within a day, and are none when they end as they begin', () => {
    const noon = { from: '13:00', to: '14:00' };
    expect(until('2026-12-19T04:30:00Z', 'Asia/Seoul', noon)).toBe('2026-12-19T05:00:00.000Z');
    expect(until('2026-12-19T15:00:00Z', 'Asia/Seoul', noon)).toBeUndefined();
    expect(
      until('2026-12-19T15:00:00Z', 'Asia/Seoul', { from: '08:00', to: '08:00' }),
    ).toBeUndefined();
  });

  it('end by the clock on the wall in a night that is an hour short, and not twice in one that is longer', () => {
    expect(until('2026-03-08T04:30:00Z', 'America/New_York')).toBe('2026-03-08T12:00:00.000Z');
    const short = { from: '22:00', to: '01:30' };
    expect(until('2026-11-01T05:15:00Z', 'America/New_York', short)).toBe(
      '2026-11-01T05:30:00.000Z',
    );
    // A quarter past one for the second time.
    expect(until('2026-11-01T06:15:00Z', 'America/New_York', short)).toBeUndefined();
  });
});
