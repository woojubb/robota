/** A button acts on what its own card told, however much has happened to the entry since. */
import { describe, expect, it } from 'vitest';

import type { IEntryView } from '../../../shared/contract';
import { setting } from './setting';

const english = { locale: 'en' } as const;
const daily = { kind: 'remind', title: 'Pills', time: '21:00', repeat: { every: 'day' } } as const;
const [FIRST, SECOND] = [Date.parse('2026-12-19T12:00:00Z'), Date.parse('2026-12-20T12:00:00Z')];
const MORNING = Date.parse('2026-12-19T23:00:00Z');

type TSetting = ReturnType<typeof setting>;
const told = (s: TSetting): string =>
  String(s.sql.all('SELECT id FROM occurrences ORDER BY told_at DESC LIMIT 1')[0]?.['id']);

describe('"done" on a reminder that repeats', () => {
  it('is about that one, also when it is pressed on the next day before the next one', async () => {
    const s = setting(english);
    const { id } = await s.add(daily);
    await s.until(FIRST);
    const card = told(s);
    await s.until(MORNING);
    expect((await s.press('done', card)).status).toBe(200);
    expect(s.buttons(card)).toEqual([]);
    expect(s.ports.agenda.view(id)).toMatchObject({ speaksAt: new Date(SECOND).toISOString() });
    expect(s.said()).toHaveLength(1);
    await s.until(SECOND);
    expect(s.texts()).toEqual(['Your reminder for 9 p.m.: Pills.']);
  });

  it('ends what was put off', async () => {
    const s = setting(english);
    await s.add(daily);
    await s.until(FIRST);
    await s.press('hour');
    await s.press('done');
    s.said();
    await s.until(SECOND - 1);
    expect(s.texts()).toEqual([]);
    await s.until(SECOND);
    expect(s.texts()).toHaveLength(1);
  });

  it('on the agenda itself is also about the time still to come today, once', async () => {
    const s = setting(english);
    const { id } = await s.add(daily);
    await s.until(MORNING);
    s.said();
    for (let times = 0; times < 2; times += 1) {
      const entry = await s.change(id, { state: 'done' });
      expect(entry.at).toBe('2026-12-21T12:00:00.000Z');
      expect(entry.speaksAt).toBe('2026-12-21T12:00:00.000Z');
    }
    await s.until(SECOND);
    expect(s.texts()).toEqual([]);
  });
});

describe('the card of an entry that was moved since', () => {
  it('has no buttons, and what is pressed all the same leaves the entry alone', async () => {
    for (const [answer, status] of [
      ['done', 200],
      ['hour', 409],
      ['tomorrow', 409],
    ] as const) {
      const s = setting(english);
      const { id } = await s.add({
        kind: 'remind',
        title: 'Call',
        date: '2026-12-19',
        time: '10:00',
      });
      await s.until('2026-12-19T01:00:00Z');
      const card = told(s);
      expect(s.buttons(card)).toEqual(['done', 'hour', 'tomorrow']);
      const moved = await s.change(id, { date: '2026-12-25', time: '15:00' });
      expect(s.buttons(card)).toEqual([]);
      expect((await s.press(answer, card)).status, answer).toBe(status);
      expect(s.ports.agenda.view(id)).toEqual(moved);
      s.said();
      await s.until('2026-12-25T06:00:00Z');
      expect(s.texts()).toEqual(['Your reminder for 3 p.m.: Call.']);
    }
  });

  it('keeps its buttons when the entry only got another name', async () => {
    const s = setting(english);
    const { id } = await s.add({
      kind: 'remind',
      title: 'Call',
      date: '2026-12-19',
      time: '10:00',
    });
    await s.until('2026-12-19T01:00:00Z');
    await s.change(id, { title: 'Call Minsu' });
    expect(s.buttons()).toEqual(['done', 'hour', 'tomorrow']);
  });
});

describe('what was put off', () => {
  const entries = [
    { kind: 'appointment', title: 'Dentist', date: '2026-12-19', time: '15:00', leadMinutes: 180 },
    { kind: 'remind', title: 'Dentist', date: '2026-12-19', time: '12:00' },
  ] as const;

  it('is still said when the entry was done or removed by mistake and taken back', async () => {
    for (const entry of entries)
      for (const how of ['done', 'removed']) {
        const s = setting(english);
        const { id } = await s.add(entry);
        await s.until('2026-12-19T03:00:00Z');
        await s.press('hour');
        if (how === 'done') await s.press('done');
        else await s.remove(id);
        const back: IEntryView = await s.change(id, { state: 'open' });
        expect(back.speaksAt, how).toBe('2026-12-19T04:00:00.000Z');
        expect(s.buttons()).toEqual(['done']);
        s.said();
        await s.until('2026-12-19T09:00:00Z');
        expect(s.texts(), `${entry.kind} ${how}`).toHaveLength(1);
      }
  });

  it('is over when it was taken back after that time', async () => {
    const s = setting(english);
    const { id } = await s.add(entries[0]);
    await s.until('2026-12-19T03:00:00Z');
    await s.press('hour');
    await s.press('done');
    s.said();
    await s.until('2026-12-19T04:30:00Z');
    await s.change(id, { state: 'open' });
    await s.until('2026-12-19T09:00:00Z');
    expect(s.texts()).toEqual([]);
  });
});

describe('another zone', () => {
  it('takes away no reminder whose time had come', async () => {
    for (const zone of ['Asia/Tokyo', 'Asia/Shanghai', 'Europe/Berlin']) {
      const s = setting(english);
      const { id } = await s.add({ ...daily, time: '10:00' });
      // The alarm is late by three minutes.
      s.world.now = Date.parse('2026-12-19T01:03:00Z');
      await s.request('PATCH /profile', { body: { zone } });
      await s.until('2026-12-19T01:05:00Z');
      expect(s.texts(), zone).toHaveLength(1);
      const { speaksAt = '' } = s.ports.agenda.view(id) ?? {};
      const hour = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeStyle: 'short' });
      expect(hour.format(new Date(speaksAt)), zone).toBe('10:00');
    }
  });
});
