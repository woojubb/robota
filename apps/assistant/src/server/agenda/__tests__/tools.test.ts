import { describe, expect, it } from 'vitest';

import { setting } from './setting';

const papers = { kind: 'remind', title: 'Tax papers', date: '2026-12-20', time: '09:00' };

describe('add_entry', () => {
  it('says back what was stored, with weekday, date, time and zone', () => {
    const s = setting();
    const outcome = s.tool('add_entry', papers);
    expect(outcome.output).toBe(
      'Saved e1: remind "Tax papers", once, Sunday 20 December 2026, 09:00 (Asia/Seoul). Tell them this date and time.',
    );
    expect(outcome.entries).toEqual([s.ports.agenda.open(1)[0]?.id]);
    expect(s.tool('add_entry', papers)).toMatchObject({
      output: expect.stringContaining('already, nothing was added: e1') as string,
      entries: outcome.entries,
    });
  });

  it.each([
    [
      { kind: 'look', title: 'Insurance', date: null, time: '10:00', repeat: { every: 'weekday' } },
      'look "Insurance", every weekday, Monday to Friday, next Monday 21 December 2026, 10:00 (Asia/Seoul)',
    ],
    [
      {
        kind: 'remind',
        title: 'Yoga',
        date: '',
        time: '19:00',
        repeat: { every: 'week', days: [4, 1] },
      },
      'remind "Yoga", every week on Monday, Thursday, next Monday 21 December 2026, 19:00 (Asia/Seoul)',
    ],
    [
      { ...papers, title: 'Rent', date: '2026-12-31', repeat: { every: 'month' } },
      'every month on day 31, or the last day of a shorter month, next Thursday 31 December 2026',
    ],
    [
      { ...papers, title: 'Leap', date: '2024-02-29', repeat: { every: 'year' } },
      'every year on 29 February, next Sunday 28 February 2027',
    ],
    [{ kind: 'todo', title: 'Blanket' }, 'todo "Blanket", no date'],
    [
      { kind: 'todo', title: 'Parcel', date: '2026-12-22' },
      'todo "Parcel", for Tuesday 22 December 2026',
    ],
    [
      { kind: 'appointment', title: 'Dentist', date: '2026-12-21', time: '15:00' },
      'you remind them Monday 21 December 2026, 14:00 (Asia/Seoul)',
    ],
    [
      { kind: 'appointment', title: 'Dentist', date: '2026-12-19', time: '10:00' },
      'you remind them Saturday 19 December 2026, 09:50 (Asia/Seoul), only 10 minutes before',
    ],
    [
      { kind: 'appointment', title: 'Dentist', date: '2026-12-19', time: '09:45' },
      'it begins too soon for a reminder',
    ],
    [{ ...papers, repeat: { every: 'once' } }, 'remind "Tax papers", once, Sunday 20 December'],
    [{ ...papers, time: '14:00:00' }, 'Sunday 20 December 2026, 14:00'],
    [{ ...papers, time: '9:30' }, 'Sunday 20 December 2026, 09:30'],
    [{ ...papers, date: '2026-12-20T09:00' }, 'Sunday 20 December 2026, 09:00'],
    [{ ...papers, date: '2026-12-20T14:00:00', time: null }, 'Sunday 20 December 2026, 14:00'],
    [
      { kind: 'todo', title: 'Parcel', date: '2026-12-22T00:00:00' },
      'todo "Parcel", for Tuesday 22 December 2026',
    ],
    [
      { ...papers, date: null, repeat: { every: 'weekday', days: [5, 1, 2, 3, 4] } },
      'every weekday, Monday to Friday, next Monday 21 December 2026, 09:00',
    ],
  ])('names the rhythm and when it speaks: %#', (args, words) => {
    expect(setting().tool('add_entry', args).output).toContain(words);
  });

  it.each([
    [
      { ...papers, date: '2026-12-19', time: '09:00' },
      'Nothing was saved. That time has passed. It is now Saturday 19 December 2026, 09:41 (Asia/Seoul).',
    ],
    [{ ...papers, time: undefined }, 'A time is needed. Ask for it, or make it a todo.'],
    [{ ...papers, kind: 'todo' }, 'A todo has no time'],
    [{ ...papers, date: 'tomorrow' }, 'Give it as YYYY-MM-DD.'],
    [{ ...papers, repeat: { every: 'day', days: [1] } }, 'days go with every: week only.'],
    [{ ...papers, repeat: { every: 'weekday', days: [1, 3] } }, 'days go with every: week only.'],
    [{ ...papers, date: '2026-12-20T00:00', time: null }, 'A time is needed.'],
    [{ ...papers, date: '2026-12-20T09:00Z' }, 'Give it as YYYY-MM-DD.'],
    [{ ...papers, time: '25:00:00' }, 'Give it as HH:MM, 24 hours.'],
  ])('gives a reason to act on when nothing was saved: %#', async (args, words) => {
    const s = setting();
    const outcome = s.tool('add_entry', args);
    expect(outcome.isError).toBe(true);
    expect(outcome.output).toContain(words);
    expect(await s.list()).toEqual([]);
  });
});

describe('change_entries and remove_entries', () => {
  it('change all that is named or nothing', async () => {
    const s = setting();
    s.tool('add_entry', papers);
    s.tool('add_entry', { ...papers, title: 'Yoga', date: '2026-12-24' });
    expect(s.tool('change_entries', { refs: ['e1', 'e2'], time: '10:00' }).output).toBe(
      'Now e1: remind "Tax papers", once, Sunday 20 December 2026, 10:00 (Asia/Seoul).\n' +
        'Now e2: remind "Yoga", once, Thursday 24 December 2026, 10:00 (Asia/Seoul).',
    );
    const refused = s.tool('change_entries', { refs: ['e1', 'e9'], title: 'New' });
    expect(refused).toMatchObject({
      isError: true,
      output: expect.stringContaining('no entry "e9"') as string,
    });
    expect(await s.list()).toEqual(['Tax papers', 'Yoga']);
    expect(s.tool('change_entries', { refs: ['e1'] }).isError).toBe(true);
    expect(s.tool('change_entries', { title: 'New' }).isError).toBe(true);
    s.world.now = Date.parse('2026-12-23T00:00:00Z');
    expect(s.tool('change_entries', { refs: ['e2', 'e1'], date: '2026-12-22' }).isError).toBe(true);
    expect(s.ports.agenda.next()?.at).toBe('2026-12-24T01:00:00.000Z');
  });

  it('end a repeat when that is said, and not for a field that was left empty', () => {
    const s = setting();
    s.tool('add_entry', { ...papers, date: null, title: 'Pills', repeat: { every: 'day' } });
    const call = (args: Record<string, unknown>) =>
      s.ports.agent.carryOut([{ id: 'c1', name: 'change_entries', arguments: args }], s.call)[0];
    const empty = { kind: null, title: null, date: null, leadMinutes: null, done: null };
    expect(call({ refs: ['e1'], ...empty, time: '22:00', repeat: null })?.output).toContain(
      'Now e1: remind "Pills", every day, next Saturday 19 December 2026, 22:00',
    );
    expect(
      call({ refs: ['e1'], ...empty, time: null, repeat: { every: 'day', days: null } })?.output,
    ).toContain('every day, next Saturday 19 December 2026, 22:00');
    const ended = call({ refs: ['e1'], repeat: { every: 'once', days: [] } });
    expect(ended?.output).toContain('Now e1: remind "Pills", once, Saturday 19 December 2026');
    expect(call({ refs: ['e1'], ...empty, time: null, repeat: null })?.isError).toBe(true);
  });

  it('say when something is done, and when it goes on', () => {
    const s = setting();
    s.tool('add_entry', papers);
    s.tool('add_entry', { ...papers, title: 'Vitamins', repeat: { every: 'day' } });
    expect(s.tool('change_entries', { refs: ['e1', 'e2'], done: true }).output).toBe(
      'Done e1: remind "Tax papers", once, Sunday 20 December 2026, 09:00 (Asia/Seoul).\n' +
        'Done for now e2: remind "Vitamins", every day, next Sunday 20 December 2026, 09:00 (Asia/Seoul).',
    );
    expect(s.tool('change_entries', { refs: ['e1'], title: 'x' }).output).toContain('done already');
    expect(s.tool('change_entries', { refs: ['e1'], done: false }).output).toContain('Now e1');
    expect(s.tool('remove_entries', { refs: ['e1'] }).output).toContain('Removed e1');
    expect(s.tool('remove_entries', { refs: ['e1'] }).isError).toBe(true);
  });

  it('put only what they would really change on a card, and leave the rest to be refused', async () => {
    const s = setting({ locale: 'en' });
    const { id } = await s.add({ kind: 'todo', title: 'Parcel' });
    s.call.refs.ref('e', id);
    const many = (args: object) =>
      s.person.features
        .flatMap((part) => part.tools ?? [])
        .find(({ name }) => name === 'change_entries')
        ?.many?.({ refs: ['e1'], ...args }, s.call);
    expect(
      many({
        title: ' Two\nlines ',
        time: '',
        repeat: { every: 'week', days: [3, 1, 3] },
        done: true,
        colour: 'red',
      })?.change,
    ).toEqual({ title: 'Two lines', repeat: { every: 'week', days: [1, 3] }, done: true });
    // As the page shows it and the route takes it.
    expect(many({ repeat: { every: 'once' } })?.change).toEqual({ repeat: null });
    expect(many({ time: '9:00', repeat: null })?.change).toEqual({ time: '09:00' });
    for (const wrong of [
      { time: '25:00' },
      { date: 'tomorrow' },
      { repeat: { every: 'hour' } },
      {},
    ]) {
      expect(many(wrong)).toBeUndefined();
      expect(s.tool('change_entries', { refs: ['e1'], ...wrong }).isError).toBe(true);
    }
  });

  it('name their targets, so that many wait for the person, and are not for what a web page wants', () => {
    const s = setting();
    s.tool('add_entry', papers);
    const tools = s.person.features.flatMap((part) => part.tools ?? []);
    const tool = (name: string) => tools.find((one) => one.name === name);
    const [id] = s.ports.agenda.open(1).map((entry) => entry.id);
    expect(tool('change_entries')?.many?.({ refs: ['e1', 'e9'], time: '10:00' }, s.call)).toEqual({
      what: 'entries',
      does: 'change',
      ids: [id],
      change: { time: '10:00' },
    });
    expect(tool('remove_entries')?.many?.({ refs: ['e1'] }, s.call)).toEqual({
      what: 'entries',
      does: 'remove',
      ids: [id],
    });
    expect(tools.filter(({ ownWishOnly }) => ownWishOnly).map(({ name }) => name)).toEqual(
      expect.arrayContaining(['change_entries', 'remove_entries']),
    );
    expect(tool('add_entry')?.ownWishOnly).toBeUndefined();
  });

  it('change the time of the briefing, and nothing else of it', () => {
    const s = setting({ locale: 'en' });
    s.ports.agenda.setBriefing({ on: true });
    s.call.refs.ref('e', s.ports.agenda.open(1)[0]?.id ?? '');
    expect(s.tool('change_entries', { refs: ['e1'], time: '07:30' }).output).toContain(
      'briefing "Morning briefing", every day, next Sunday 20 December 2026, 07:30',
    );
    expect(s.ports.agenda.briefing()).toEqual({ on: true, at: '07:30' });
    expect(s.tool('change_entries', { refs: ['e1'], title: 'x' }).isError).toBe(true);
    expect(s.tool('change_entries', { refs: ['e1'], done: true }).isError).toBe(true);
    s.tool('remove_entries', { refs: ['e1'] });
    expect(s.ports.agenda.briefing()).toEqual({ on: false, at: '07:30' });
  });
});

describe('list_entries', () => {
  it('gives what is set between two dates, with names to use', () => {
    const s = setting();
    s.tool('add_entry', papers);
    s.tool('add_entry', {
      ...papers,
      title: 'Yoga',
      date: '2026-12-24',
      repeat: { every: 'week' },
    });
    expect(s.tool('list_entries', { from: '2026-12-28', to: '2027-01-03' }).output).toBe(
      'e2: remind "Yoga", every week on Thursday, next Thursday 31 December 2026, 09:00 (Asia/Seoul)',
    );
    expect(s.tool('list_entries', { from: '2026-12-21', to: '2026-12-22' }).output).toContain(
      'Nothing is set',
    );
    for (const args of [{ from: '2026-12-22', to: '2026-12-21' }, { from: 'today' }])
      expect(s.tool('list_entries', args).isError).toBe(true);
  });
});
