import { describe, expect, it, vi } from 'vitest';

import { validTimeZone } from '../../text.js';
import { namedMoment } from '../named.js';
import { addDays, isClock, isDate, machineZone, weekday, zonedParts, zonedTime } from '../zone.js';

const at = (date: string, time: string, zone: string) =>
  new Date(zonedTime(date, time, zone)).toISOString();

describe('a wall clock', () => {
  it('means the moment it shows', () => {
    expect(at('2026-12-20', '09:00', 'Asia/Seoul')).toBe('2026-12-20T00:00:00.000Z');
    expect(at('2026-07-01', '09:00', 'America/New_York')).toBe('2026-07-01T13:00:00.000Z');
    expect(at('2026-12-20', '00:00', 'Pacific/Kiritimati')).toBe('2026-12-19T10:00:00.000Z');
  });

  it('means the first of an hour that happens twice', () => {
    expect(at('2026-11-01', '01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
    expect(at('2026-10-25', '02:30', 'Europe/Berlin')).toBe('2026-10-25T00:30:00.000Z');
  });

  it('moves on by the gap in an hour that is skipped', () => {
    expect(at('2026-03-08', '02:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
    expect(at('2026-03-29', '02:30', 'Europe/Berlin')).toBe('2026-03-29T01:30:00.000Z');
    expect(at('2026-10-04', '02:15', 'Australia/Lord_Howe')).toBe('2026-10-03T15:45:00.000Z');
  });

  it('reads back what it was', () => {
    for (const zone of ['Asia/Seoul', 'America/New_York', 'Asia/Kathmandu', 'UTC'])
      expect(zonedParts(zonedTime('2026-12-31', '23:59', zone), zone)).toEqual({
        date: '2026-12-31',
        time: '23:59',
      });
  });
});

describe('the zone of the machine', () => {
  it('does not accept a fixed offset as a named profile zone', () => {
    expect(validTimeZone('+09:00')).toBe(false);
    expect(validTimeZone(undefined)).toBe(false);
  });

  it('is the one its own clock shows', () => {
    const zone = machineZone();
    expect(validTimeZone(zone)).toBe(true);
    const noon = new Date(2026, 6, 1, 12, 34);
    expect(zonedParts(noon.getTime(), zone)).toEqual({ date: '2026-07-01', time: '12:34' });
  });

  it('keeps quiet hours on a machine whose time zone has no name', () => {
    const name = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ timeZone: undefined } as unknown as Intl.ResolvedDateTimeFormatOptions);
    const offset = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-540);
    try {
      const morning = Date.parse('2026-12-20T00:00:00Z');
      expect(machineZone()).toBe('Etc/GMT-9');
      expect(zonedParts(morning, machineZone())).toEqual({ date: '2026-12-20', time: '09:00' });

      offset.mockReturnValue(-345);
      expect(zonedParts(morning, machineZone())).toEqual({ date: '2026-12-20', time: '05:45' });
    } finally {
      name.mockRestore();
      offset.mockRestore();
    }
  });
});

describe('a moment in words', () => {
  it('names the weekday and the zone', () => {
    expect(namedMoment(Date.parse('2026-12-19T15:30:00Z'), 'Asia/Seoul')).toBe(
      'Sunday 20 December 2026, 00:30 (Asia/Seoul)',
    );
  });
});

describe('dates', () => {
  it('are counted in days, over the ends of months and clock changes', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
    expect(weekday('2026-12-20')).toBe(7);
    expect(weekday('2026-12-21')).toBe(1);
  });

  it('and times are refused when there are none such', () => {
    expect(['2026-02-29', '2026-13-01', '26-1-1', ''].filter(isDate)).toEqual([]);
    expect(isDate('2028-02-29')).toBe(true);
    expect(['24:00', '9:00', '09:60', ''].filter(isClock)).toEqual([]);
    expect(isClock('23:59')).toBe(true);
  });
});
