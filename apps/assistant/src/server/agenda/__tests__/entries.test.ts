import { describe, expect, it } from 'vitest';

import { LIMITS, type IEntryView } from '../../../shared/contract';
import { HOUR, setting } from './setting';

const papers = { kind: 'remind', title: 'Tax papers', date: '2026-12-20', time: '09:00' } as const;

describe('an entry', () => {
  it('is kept as the moment the clock of the person means', async () => {
    const s = setting();
    const entry = await s.add(papers);
    expect(entry).toMatchObject({
      ...papers,
      state: 'open',
      at: '2026-12-20T00:00:00.000Z',
      speaksAt: '2026-12-20T00:00:00.000Z',
    });
    expect(s.ports.agenda.view(entry.id)).toEqual(entry);
    expect(s.world.alarm).toBe(Date.parse('2026-12-20T00:00:00Z'));
    expect(s.core.revs().agenda).toBeGreaterThan(0);
  });

  it.each([
    ['no title', { kind: 'remind', date: '2026-12-20', time: '09:00' }, 'invalid'],
    ['a title that is too long', { ...papers, title: 'x'.repeat(121) }, 'invalid'],
    ['a kind there is not', { ...papers, kind: 'briefing' }, 'invalid'],
    ['no time', { ...papers, time: undefined }, 'invalid'],
    ['no date', { ...papers, date: undefined }, 'invalid'],
    ['a date there is not', { ...papers, date: '2027-02-29' }, 'invalid'],
    ['a time there is not', { ...papers, time: '24:00' }, 'invalid'],
    [
      'a day of the week there is not',
      { ...papers, repeat: { every: 'week', days: [8] } },
      'invalid',
    ],
    ['a repeat there is not', { ...papers, repeat: { every: 'hour' } }, 'invalid'],
    ['a lead for what is no appointment', { ...papers, leadMinutes: 5 }, 'invalid'],
    ['a todo with a time', { kind: 'todo', title: 'x', time: '09:00' }, 'invalid'],
    [
      'a monthly repeat without its day',
      { ...papers, date: undefined, repeat: { every: 'month' } },
      'invalid',
    ],
    ['yesterday', { ...papers, date: '2026-12-18' }, 'past'],
    ['a moment ago', { ...papers, date: '2026-12-19', time: '09:41' }, 'past'],
    ['a todo for yesterday', { kind: 'todo', title: 'x', date: '2026-12-18' }, 'past'],
  ])('is refused with %s, and nothing is kept', async (_what, body, code) => {
    const s = setting();
    const answer = await s.request('POST /agenda', { body });
    expect(answer.body).toMatchObject({ error: { code } });
    expect(await s.list()).toEqual([]);
    expect(s.world.alarm).toBeNull();
  });

  it('that is there already is given back', async () => {
    const s = setting();
    const first = await s.add(papers);
    expect((await s.add({ ...papers, title: ' Tax  papers ' })).id).toBe(first.id);
    expect((await s.add({ kind: 'todo', title: 'Blanket' })).id).toBe(
      (await s.add({ kind: 'todo', title: 'Blanket' })).id,
    );
    expect((await s.add({ ...papers, time: '10:00' })).id).not.toBe(first.id);
    expect((await s.add({ ...papers, repeat: { every: 'day' } })).id).not.toBe(first.id);
    await s.remove(first.id);
    expect((await s.add(papers)).id).not.toBe(first.id);
  });

  it('that repeats may have begun long ago, and starts today when no date is given', async () => {
    const s = setting();
    expect(
      await s.add({ ...papers, title: 'Birthday', date: '1992-05-03', repeat: { every: 'year' } }),
    ).toMatchObject({ date: '1992-05-03', at: '2027-05-03T00:00:00.000Z' });
    expect(
      await s.add({
        ...papers,
        title: 'Yoga',
        date: undefined,
        time: '19:00',
        repeat: { every: 'week', days: [4, 4, 1] },
      }),
    ).toMatchObject({ repeat: { every: 'week', days: [1, 4] }, at: '2026-12-21T10:00:00.000Z' });
    expect(
      await s.add({ ...papers, title: 'Vitamins', date: undefined, repeat: { every: 'day' } }),
    ).toMatchObject({ at: '2026-12-20T00:00:00.000Z' });
  });

  it('is one of at most so many, and of fewer looks that repeat', async () => {
    const s = setting();
    for (let i = 0; i < LIMITS.repeatingLooks; i += 1)
      await s.add({ kind: 'look', title: `Look ${i}`, time: '10:00', repeat: { every: 'day' } });
    const sixth = { kind: 'look', title: 'One more', time: '10:00', repeat: { every: 'day' } };
    expect((await s.request('POST /agenda', { body: sixth })).status).toBe(422);
    for (let i = LIMITS.repeatingLooks; i < LIMITS.entries; i += 1)
      await s.add({ kind: 'todo', title: `Todo ${i}` });
    const answer = await s.request('POST /agenda', { body: papers });
    expect(answer.body).toMatchObject({ error: { code: 'full' } });
  });
});

describe('an appointment', () => {
  const dentist = { kind: 'appointment', title: 'Dentist', date: '2026-12-19' } as const;

  it('is mentioned an hour before, or as long before as was said', async () => {
    const s = setting();
    expect(await s.add({ ...dentist, time: '15:00' })).toMatchObject({
      leadMinutes: 60,
      at: '2026-12-19T06:00:00.000Z',
      speaksAt: '2026-12-19T05:00:00.000Z',
    });
    expect(
      await s.add({ ...dentist, date: '2026-12-24', time: '15:00', leadMinutes: 1440 }),
    ).toMatchObject({ speaksAt: '2026-12-23T06:00:00.000Z' });
  });

  it('that begins sooner is mentioned ten minutes before, and not at all when that has passed', async () => {
    const s = setting();
    expect(await s.add({ ...dentist, time: '10:00' })).toMatchObject({
      speaksAt: '2026-12-19T00:50:00.000Z',
    });
    const soon = await s.add({ ...dentist, title: 'Call', time: '09:50' });
    expect(soon).toMatchObject({ state: 'open', at: '2026-12-19T00:50:00.000Z' });
    expect(soon.speaksAt).toBeUndefined();
  });

  it('that repeats and begins sooner is mentioned the next time at its own time', async () => {
    const s = setting();
    const call = { ...dentist, time: '09:50', repeat: { every: 'day' } } as const;
    expect(await s.add(call)).toMatchObject({
      at: '2026-12-19T00:50:00.000Z',
      speaksAt: '2026-12-19T23:50:00.000Z',
    });
    await s.until('2026-12-19T00:51:00Z');
    expect(s.ports.agenda.next()).toEqual({ title: 'Dentist', at: '2026-12-20T00:50:00.000Z' });
    expect(s.said()).toEqual([]);
  });
});

describe('a change', () => {
  it('takes what is given over what stands', async () => {
    const s = setting();
    const { id } = await s.add(papers);
    expect(await s.change(id, { time: '10:30' })).toMatchObject({
      title: 'Tax papers',
      at: '2026-12-20T01:30:00.000Z',
    });
    expect(await s.change(id, { title: 'All the papers' })).toMatchObject({
      title: 'All the papers',
      at: '2026-12-20T01:30:00.000Z',
    });
    expect(await s.change(id, { repeat: { every: 'month' }, date: '2026-12-31' })).toMatchObject({
      at: '2026-12-31T01:30:00.000Z',
    });
    expect(await s.change(id, { repeat: null })).toMatchObject({ date: '2026-12-31' });
    const todo = await s.change(id, { kind: 'todo' });
    expect(todo).toMatchObject({ kind: 'todo', title: 'All the papers' });
    expect(todo.at ?? todo.date ?? todo.time).toBeUndefined();
  });

  it('to a time that has passed leaves everything as it was', async () => {
    const s = setting();
    const entry = await s.add(papers);
    const answer = await s.request(`PATCH /agenda/${entry.id}`, {
      body: { title: 'New', date: '2026-12-19', time: '08:00' },
    });
    expect(answer.body).toMatchObject({ error: { code: 'past' } });
    expect(s.ports.agenda.view(entry.id)).toEqual(entry);
  });

  it('of the name alone is possible also when the time has passed', async () => {
    const s = setting();
    const { id } = await s.add(papers);
    await s.until('2026-12-20T01:00:00Z');
    expect(await s.change(id, { ...papers, title: 'Papers' })).toMatchObject({ title: 'Papers' });
  });

  it('of somebody else is told apart by what it changes, not by time passing', async () => {
    const s = setting();
    const { id, updatedAt } = await s.add({ ...papers, repeat: { every: 'day' } });
    await s.until('2026-12-21T01:00:00Z');
    expect(s.ports.agenda.view(id)?.updatedAt).toBe(updatedAt);
    const first = await s.change(id, { title: 'A' });
    const second = await s.change(id, { title: 'B' });
    expect(Date.parse(second.updatedAt)).toBeGreaterThan(Date.parse(first.updatedAt));
  });
});

describe('what is removed or done', () => {
  it('can be taken back within a day and speaks again; after that it is gone for good', async () => {
    const s = setting();
    const { id } = await s.add(papers);
    expect(await s.remove(id)).toMatchObject({ state: 'gone' });
    expect(await s.list()).toEqual([]);
    expect(await s.change(id, { state: 'open' })).toMatchObject({
      state: 'open',
      speaksAt: '2026-12-20T00:00:00.000Z',
    });
    await s.remove(id);
    await s.until(s.world.now + 23 * HOUR);
    expect(s.ports.agenda.view(id)?.state).toBe('gone');
    await s.until(s.world.now + HOUR);
    expect(s.ports.agenda.view(id)).toBeUndefined();
    expect((await s.request(`PATCH /agenda/${id}`, { body: { state: 'open' } })).status).toBe(404);
    expect(s.sql.all('SELECT * FROM agenda')).toEqual([]);
    expect(s.said()).toEqual([]);
  });

  it('is removed as a whole or not at all', async () => {
    const s = setting();
    const { id } = await s.add({ ...papers, kind: 'look', date: '2026-12-19', time: '09:50' });
    await s.until(s.world.now);
    const states = () => s.sql.all('SELECT state FROM occurrences').map(({ state }) => state);
    expect(states()).toEqual(['preparing']);
    s.seen.breaksRefresh = true;
    expect((await s.request(`DELETE /agenda/${id}`)).status).toBe(503);
    expect(states()).toEqual(['preparing']);
    expect(s.ports.agenda.view(id)?.state).toBe('open');
  });

  it('is not told', async () => {
    const s = setting();
    const { id } = await s.add(papers);
    expect(await s.change(id, { state: 'done' })).toMatchObject({ state: 'done' });
    expect(s.world.alarm).toBeNull();
    await s.until('2026-12-21T00:00:00Z');
    expect(s.said()).toEqual([]);
    expect((await s.request(`PATCH /agenda/${id}`, { body: { title: 'x' } })).status).toBe(409);
    expect(await s.change(id, { state: 'open' })).toMatchObject({ state: 'open' });
  });

  it('once of what repeats skips the time that is still to come today', async () => {
    const s = setting();
    const { id } = await s.add({
      ...papers,
      date: undefined,
      time: '21:00',
      repeat: { every: 'day' },
    });
    expect(await s.change(id, { state: 'done' })).toMatchObject({
      state: 'open',
      at: '2026-12-20T12:00:00.000Z',
    });
    await s.until('2026-12-19T13:00:00Z');
    expect(s.said()).toEqual([]);
    expect(await s.change(id, { state: 'done' })).toMatchObject({ at: '2026-12-20T12:00:00.000Z' });
  });
});

describe('the order', () => {
  it('is that of time, todos after everything that has one', async () => {
    const s = setting();
    await s.add({ kind: 'todo', title: 'Blanket' });
    await s.add({ kind: 'todo', title: 'Parcel', date: '2026-12-20' });
    await s.add({ ...papers, title: 'Insurance', date: '2026-12-31' });
    await s.add({
      kind: 'appointment',
      title: 'Yoga',
      date: '2026-12-24',
      time: '19:00',
      repeat: { every: 'week' },
    });
    await s.add(papers);
    s.ports.agenda.setBriefing({ on: true });
    const list = await s.list();
    expect(list.slice(1)).toEqual(['Tax papers', 'Yoga', 'Insurance', 'Parcel', 'Blanket']);
    expect(s.ports.agenda.open(3).map(({ title }) => title)).toEqual(list.slice(0, 3));
    expect(s.ports.agenda.next()).toEqual({ title: 'Tax papers', at: '2026-12-20T00:00:00.000Z' });
  });

  it('between two dates has what repeats at its first time there', async () => {
    const s = setting();
    await s.add(papers);
    await s.add({ kind: 'todo', title: 'Parcel', date: '2026-12-31' });
    await s.add({ kind: 'todo', title: 'Blanket' });
    await s.add({
      ...papers,
      title: 'Yoga',
      date: '2026-12-24',
      time: '19:00',
      repeat: { every: 'week' },
    });
    const between = (from: string, to: string) =>
      s.ports.agenda.between(from, to).map(({ title, at }) => [title, at]);
    expect(between('2026-12-20', '2026-12-20')).toEqual([
      ['Tax papers', '2026-12-20T00:00:00.000Z'],
    ]);
    expect(between('2026-12-28', '2026-12-31')).toEqual([
      ['Yoga', '2026-12-31T10:00:00.000Z'],
      ['Parcel', undefined],
    ]);
    expect(between('2026-12-21', '2026-12-23')).toEqual([]);
  });

  it('lets go of what was told and not answered after a day', async () => {
    const s = setting();
    await s.add(papers);
    await s.until('2026-12-20T12:00:00Z');
    expect(await s.list()).toEqual(['Tax papers']);
    expect(s.ports.agenda.next()).toBeUndefined();
    await s.until('2026-12-21T00:00:00Z');
    expect(await s.list()).toEqual([]);
  });
});

describe('a person who moves to another zone', () => {
  it('keeps the moments that come once and the wall clock of what repeats', async () => {
    const s = setting();
    const once = await s.add(papers);
    const daily = await s.add({ ...papers, title: 'Vitamins', repeat: { every: 'day' } });
    await s.request('PATCH /profile', { body: { zone: 'America/New_York' } });
    expect(s.ports.agenda.view(once.id)).toMatchObject({
      at: '2026-12-20T00:00:00.000Z',
      date: '2026-12-19',
      time: '19:00',
    });
    expect(s.ports.agenda.view(daily.id)).toMatchObject({
      at: '2026-12-20T14:00:00.000Z',
      time: '09:00',
    });
    // By hand it is now the clock over there that counts.
    expect(await s.change(once.id, { time: '20:00' })).toMatchObject({
      at: '2026-12-20T01:00:00.000Z',
    });
  });

  it('is not told a second time of what was mentioned already', async () => {
    const s = setting();
    await s.add({
      kind: 'appointment',
      title: 'Yoga',
      date: '2026-12-19',
      time: '12:00',
      repeat: { every: 'week' },
    });
    await s.until('2026-12-19T02:05:00Z');
    expect(s.said()).toHaveLength(1);
    await s.request('PATCH /profile', { body: { zone: 'Asia/Tokyo' } });
    await s.until('2026-12-19T04:00:00Z');
    expect(s.said()).toEqual([]);
  });
});

describe('a change of many that was allowed later', () => {
  it('leaves alone what is not as it was shown, or is not possible any more', async () => {
    const s = setting();
    const [a, b, c] = [
      await s.add({ ...papers, title: 'A' }),
      await s.add({ ...papers, title: 'B' }),
      await s.add({ ...papers, title: 'C' }),
    ];
    const ids = [a.id, b.id, c.id];
    const shown = Object.fromEntries([a, b, c].map(({ id, updatedAt }) => [id, updatedAt]));
    await s.change(b.id, { title: 'B2' });
    const apply = (does: 'remove' | 'change', change?: Record<string, unknown>) =>
      s.ports.agenda.applyMany(
        { what: 'entries', does, ids, ...(change ? { change } : {}) },
        shown,
      );
    expect(apply('change', { date: '2026-12-18' })).toEqual({ done: [], left: ids });
    expect(apply('remove')).toEqual({ done: [a.id, c.id], left: [b.id] });
    expect(await s.list()).toEqual(['B2']);
  });
});

describe('the offer of notifications', () => {
  it('comes once, after the first entry with a time of somebody who has none', async () => {
    const s = setting();
    s.seen.devices = 0;
    await s.add({ kind: 'todo', title: 'Blanket' });
    expect(s.said()).toEqual([]);
    await s.add(papers);
    expect(s.said()).toMatchObject([{ cause: 'notice', cards: [{ kind: 'push' }] }]);
    await s.add({ ...papers, time: '10:00' });
    expect(s.said()).toEqual([]);
  });

  it('waits for the answer when the entry was asked for in the conversation', async () => {
    const s = setting();
    s.seen.devices = 0;
    s.seen.turn = { id: 'turn-1', state: 'working' };
    s.tool('add_entry', papers);
    await s.until(s.world.now + 12_000);
    expect(s.said()).toEqual([]);
    s.seen.turn = undefined;
    await s.until(s.world.now + 5_000);
    expect(s.said()).toHaveLength(1);
    await s.until(s.world.now + HOUR);
    expect(s.said()).toEqual([]);
  });

  it('is not made to somebody who has a device', async () => {
    const s = setting();
    await s.add(papers);
    expect(s.said()).toEqual([]);
  });
});

describe('the list of the page', () => {
  it('also holds what was done or removed within a day, to be taken back, and runs are not told of it', async () => {
    const s = setting({ locale: 'en' });
    const day = { kind: 'remind', date: '2026-12-24', time: '09:00' } as const;
    const [done, gone] = [
      await s.add({ ...day, title: 'Papers' }),
      await s.add({ ...day, title: 'Rent' }),
    ];
    await s.add({ ...day, title: 'Yoga' });
    await s.add({ ...day, kind: 'look', title: 'Weather', date: '2026-12-19', time: '10:00' });
    await s.request('PATCH /profile', { body: { briefing: { on: true, at: '08:00' } } });
    await s.request('PATCH /profile', { body: { briefing: { on: false } } });
    const listed = async () =>
      (await s.request<{ entries: IEntryView[] }>('GET /agenda')).body.entries
        .map(({ title, state }) => `${title} ${state}`)
        .sort();
    await s.until('2026-12-19T01:30:00Z');
    await s.change(done.id, { state: 'done' });
    s.world.now += 1_000;
    await s.remove(gone.id);
    expect(await listed()).toEqual(['Papers done', 'Rent gone', 'Yoga open']);
    expect(s.ports.agenda.open(9).map(({ title }) => title)).toEqual(['Yoga']);
    expect(s.ports.agenda.between('2026-12-24', '2026-12-24')).toHaveLength(1);
    await s.change(gone.id, { state: 'open' });
    expect(await listed()).toEqual(['Papers done', 'Rent open', 'Yoga open']);
    await s.until('2026-12-20T01:30:00Z');
    expect(await listed()).toEqual(['Rent open', 'Yoga open']);
  });
});
