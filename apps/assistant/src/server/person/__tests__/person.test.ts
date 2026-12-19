import { describe, expect, it } from 'vitest';

import { stage } from '../../__tests__/stage';

describe("a person's object", () => {
  it('has no tables and answers nothing before somebody signed in', async () => {
    const s = stage({ opened: false });
    expect((await s.request('PATCH /profile', { body: { speech: 'casual' } })).status).toBe(503);
    s.person.wake();
    expect(s.sql.all("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([]);
  });

  it('is opened once; signing in elsewhere changes neither zone nor language', async () => {
    const s = stage();
    expect(s.person.open({ email: 'jiwoo@example.com', locale: 'en', zone: 'UTC' })).toEqual({
      isNew: false,
    });
    expect(s.ports.profile.get()).toMatchObject({ locale: 'ko', zone: 'Asia/Seoul' });
  });
});

describe('an object that newer code has written to', () => {
  it('is left alone by older code: nothing of it is started', () => {
    const s = stage();
    s.sql.run("UPDATE steps SET done = done + 1 WHERE part = 'agenda'");
    expect(() => s.restart()).toThrow(/newer version/u);
  });
});

describe('the profile', () => {
  it('takes what is given, the whole of it or nothing', async () => {
    const s = stage();
    const good = await s.request('PATCH /profile', {
      body: { callMe: ' Jiwoo ', speech: 'casual', quiet: { on: true, from: '22:00' } },
    });
    expect(good.body).toMatchObject({
      profile: {
        callMe: 'Jiwoo',
        speech: 'casual',
        quiet: { on: true, from: '22:00', to: '08:00' },
      },
    });
    expect((await s.request('GET /profile')).body).toEqual(good.body);
    for (const body of [
      { speech: 'rude' },
      { zone: 'Mars/Base' },
      { quiet: { from: '25:00' } },
      { callMe: 'ok', mailReminders: 'yes' },
      { callMe: 'x'.repeat(41) },
      { callMe: 5 },
    ])
      expect((await s.request('PATCH /profile', { body })).status).toBe(400);
    expect(s.ports.profile.get()).toMatchObject({ callMe: 'Jiwoo', mailReminders: true });
    await s.request('PATCH /profile', { body: { callMe: '' } });
    expect(s.ports.profile.get().callMe).toBeUndefined();
  });

  it('knows when quiet hours end, over midnight and within a day', async () => {
    const s = stage();
    const until = (moment: string) => {
      const end = s.ports.profile.quietUntil(Date.parse(moment));
      return end === undefined ? undefined : new Date(end).toISOString();
    };
    expect(until('2026-12-19T15:00:00Z')).toBe('2026-12-19T23:00:00.000Z');
    expect(until('2026-12-19T22:59:00Z')).toBe('2026-12-19T23:00:00.000Z');
    expect(until('2026-12-19T23:00:00Z')).toBeUndefined();
    expect(until('2026-12-19T14:00:00Z')).toBe('2026-12-19T23:00:00.000Z');
    await s.request('PATCH /profile', { body: { quiet: { from: '13:00', to: '14:00' } } });
    expect(until('2026-12-19T04:30:00Z')).toBe('2026-12-19T05:00:00.000Z');
    await s.request('PATCH /profile', { body: { quiet: { on: false } } });
    expect(until('2026-12-19T04:30:00Z')).toBeUndefined();
  });

  it('ends quiet hours on the right day when the clocks change', async () => {
    const s = stage({ zone: 'America/New_York' });
    const until = (moment: string) => {
      const end = s.ports.profile.quietUntil(Date.parse(moment));
      return end === undefined ? undefined : new Date(end).toISOString();
    };
    // Half past eleven on the evening before the night that is an hour short.
    expect(until('2026-03-08T04:30:00Z')).toBe('2026-03-08T12:00:00.000Z');
    await s.request('PATCH /profile', { body: { quiet: { from: '22:00', to: '01:30' } } });
    // A quarter past one for the second time: they ended before the hour came back.
    expect(until('2026-11-01T06:15:00Z')).toBeUndefined();
  });

  it('knows since when there is an account', () => {
    expect(stage().ports.profile.openedAt()).toBe(Date.parse('2026-12-19T00:41:00Z'));
  });
});
