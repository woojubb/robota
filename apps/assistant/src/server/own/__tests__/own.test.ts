import { describe, expect, it } from 'vitest';

import { HOUR, MINUTE, setting } from '../../agenda/__tests__/setting';

const look = { kind: 'look', title: 'Insurance', date: '2026-12-20', time: '10:00' } as const;
const tellAt = Date.parse('2026-12-20T01:00:00Z');
const english = { locale: 'en' } as const;
const sources = [{ title: 'A page', url: 'https://example.com/' }];

type TSetting = ReturnType<typeof setting>;
/** The run that was started last ends with this. */
function ends(s: TSetting, text: string | undefined, more: { used?: string[] } = {}): void {
  const work = s.seen.started.at(-1);
  if (!work) throw new Error('nothing was started');
  s.seen.isBusy = false;
  s.ports.own.ended(
    work,
    text === undefined ? { failed: 'unavailable' } : { text, sources, turn: 'own-turn', ...more },
  );
}

describe('a look', () => {
  it('is prepared 20 to 35 minutes ahead, once, and told at its time', async () => {
    const s = setting(english);
    await s.add(look);
    const prepareAt = s.ports.agenda.prepareAt() ?? 0;
    expect(prepareAt).toBeGreaterThanOrEqual(tellAt - 35 * MINUTE);
    expect(prepareAt).toBeLessThanOrEqual(tellAt - 20 * MINUTE);
    await s.until(prepareAt);
    s.person.wake();
    expect(s.seen.started).toEqual([
      { occurrence: expect.any(String) as string, kind: 'look', title: 'Insurance', tellAt },
    ]);
    ends(s, 'Three offers.');
    await s.until(tellAt - 1);
    expect(s.texts()).toEqual([]);
    await s.until(tellAt);
    expect(s.items).toMatchObject([
      { cause: 'look', text: 'Three offers.', sources, deliver: { urgency: 'set', at: tellAt } },
    ]);
    // What was told stands in the conversation and nowhere else.
    expect(JSON.stringify(s.sql.all('SELECT * FROM occurrences'))).not.toContain('offers');
    expect(await s.list()).toEqual([]);
    await s.until(tellAt + HOUR);
    expect(s.items).toHaveLength(1);
    expect(s.seen.started).toHaveLength(1);
  });

  it('of different entries begins at different moments', async () => {
    const s = setting(english);
    const times = new Set<number>();
    for (let i = 0; i < 8; i += 1) {
      const { id } = await s.add({ ...look, title: `Look ${i}` });
      times.add(s.ports.agenda.prepareAt() ?? 0);
      await s.remove(id);
    }
    expect(times.size).toBeGreaterThan(4);
  });

  it('is told over a restart between preparing and telling', async () => {
    const s = setting(english);
    await s.add(look);
    await s.until(tellAt - 9 * MINUTE);
    s.restart();
    ends(s, 'Three offers.');
    s.restart();
    await s.until(tellAt);
    expect(s.texts()).toEqual(['Three offers.']);
    expect(s.seen.started).toHaveLength(1);
  });

  it('without a result says so at its time and offers to try again', async () => {
    const s = setting(english);
    await s.add(look);
    await s.until(tellAt - 9 * MINUTE);
    ends(s, undefined);
    await s.until(tellAt);
    expect(s.texts()).toEqual(['I could not look this up: Insurance. Shall I try again now?']);
  });

  it('that is still worked on is told when that ends', async () => {
    const s = setting(english);
    await s.add(look);
    await s.until(tellAt + 12 * MINUTE);
    expect(s.texts()).toEqual([]);
    ends(s, 'Three offers.');
    expect(s.texts()).toEqual(['Three offers.']);
    await s.until(tellAt + HOUR);
    expect(s.items).toHaveLength(1);
  });

  it('is waited for at most 20 minutes, and what comes later is not told', async () => {
    const s = setting(english);
    await s.add(look);
    await s.until(tellAt + 20 * MINUTE);
    expect(s.texts()).toEqual(['I could not look this up: Insurance. Shall I try again now?']);
    ends(s, 'Three offers.');
    await s.until(tellAt + HOUR);
    expect(s.items).toHaveLength(1);
  });

  it('that is removed or done while it is waited for is not told', async () => {
    for (const end of ['remove', 'done'] as const) {
      const s = setting(english);
      const { id } = await s.add(look);
      await s.until(tellAt + 5 * MINUTE);
      if (end === 'remove') await s.remove(id);
      else await s.change(id, { state: 'done' });
      ends(s, 'Three offers.');
      await s.until(tellAt + HOUR);
      expect(s.texts()).toEqual([]);
    }
  });

  it('that was given another time or name is prepared anew, and the old result is dropped', async () => {
    const s = setting(english);
    const { id } = await s.add(look);
    await s.until(tellAt - 9 * MINUTE);
    const [first] = s.seen.started;
    await s.change(id, { title: 'Car insurance' });
    ends(s, 'Three offers.');
    await s.until(tellAt - 5 * MINUTE);
    expect(s.seen.started.map(({ title }) => title)).toEqual(['Insurance', 'Car insurance']);
    expect(s.seen.started[1]?.occurrence).not.toBe(first?.occurrence);
    ends(s, 'Two offers.');
    await s.change(id, { time: '12:00' });
    await s.until(tellAt);
    expect(s.texts()).toEqual([]);
    await s.until(tellAt + 2 * HOUR - 9 * MINUTE);
    ends(s, 'One offer.');
    await s.until(tellAt + 2 * HOUR);
    expect(s.texts()).toEqual(['One offer.']);
  });

  it('is still told when it gets another name, or the person another zone, while it is waited for', async () => {
    for (const how of ['name', 'zone'] as const) {
      const s = setting(english);
      const { id } = await s.add({ ...look, repeat: { every: 'day' } });
      await s.until(tellAt + 5 * MINUTE);
      if (how === 'name') await s.change(id, { title: 'Car insurance' });
      else await s.request('PATCH /profile', { body: { zone: 'Europe/Berlin' } });
      ends(s, 'Three offers.');
      expect(s.texts()).toEqual(['Three offers.']);
    }
  });

  it('that cannot be told keeps no other one waiting, and the lists are read again once it is', async () => {
    const s = setting(english);
    await s.add(look);
    await s.until(tellAt + 19 * MINUTE);
    const before = s.core.revs().agenda;
    s.seen.breaks = 'Insurance';
    await s.add({ kind: 'remind', title: 'Papers', date: '2026-12-20', time: '10:20' });
    await s.until(tellAt + 20 * MINUTE);
    expect(s.texts()).toEqual(['Your reminder for 10:20 a.m.: Papers.']);
    s.seen.breaks = undefined;
    await s.until(tellAt + 21 * MINUTE);
    expect(s.texts()).toHaveLength(2);
    expect(await s.list()).toEqual(['Papers']);
    expect(s.core.revs().agenda).toBeGreaterThan(before);
    expect(s.core.revs().agenda).toBe(s.core.revs().rev);
  });

  it('waits for another run of the assistant to end, and then begins at once', async () => {
    const s = setting(english);
    await s.add(look);
    await s.add({ ...look, title: 'Weather' });
    await s.until(tellAt - 9 * MINUTE);
    expect(s.seen.started).toHaveLength(1);
    expect(s.world.alarm).toBeGreaterThan(s.world.now);
    ends(s, 'First.');
    await s.until(s.world.now);
    expect(s.seen.started).toHaveLength(2);
    expect(s.world.logs).toEqual([]);
  });

  it('that has not begun when its time comes is waited for as long as one under way', async () => {
    for (const repeat of [undefined, { every: 'day' } as const]) {
      const s = setting(english);
      s.seen.isBusy = true;
      const { id } = await s.add({ ...look, ...(repeat ? { repeat } : {}) });
      await s.until(tellAt + 5 * MINUTE);
      expect([s.seen.started, s.texts()]).toEqual([[], []]);
      s.seen.isBusy = false;
      s.restart();
      await s.until(tellAt + 6 * MINUTE);
      expect(s.seen.started).toMatchObject([{ kind: 'look', tellAt }]);
      ends(s, 'Three offers.');
      expect(s.texts()).toEqual(['Three offers.']);
      await s.until(tellAt + HOUR);
      expect(s.items).toHaveLength(1);
      expect(s.ports.agenda.view(id)?.state).toBe(repeat ? 'open' : 'done');
      const next = s.ports.agenda.prepareAt();
      if (!repeat) expect(next).toBeUndefined();
      else expect(tellAt + 24 * HOUR - (next ?? 0)).toBeLessThanOrEqual(35 * MINUTE);
    }
  });

  it('that never began says so after twenty minutes, and one that ends too late stays silent', async () => {
    for (const begins of [false, true]) {
      const s = setting(english);
      s.seen.isBusy = true;
      await s.add(look);
      await s.until(tellAt + 15 * MINUTE);
      s.seen.isBusy = !begins;
      await s.until(tellAt + 20 * MINUTE - 1);
      expect(s.seen.started).toHaveLength(begins ? 1 : 0);
      expect(s.texts()).toEqual([]);
      await s.until(tellAt + 20 * MINUTE);
      expect(s.texts()).toEqual(['I could not look this up: Insurance. Shall I try again now?']);
      if (begins) ends(s, 'Too late.');
      await s.until(tellAt + HOUR);
      expect(s.items).toHaveLength(1);
      expect(s.seen.started).toHaveLength(begins ? 1 : 0);
      expect(s.world.logs).toEqual([]);
    }
  });

  it('that has not begun can still be removed, done or renamed', async () => {
    for (const how of ['remove', 'done', 'name'] as const) {
      const s = setting(english);
      s.seen.isBusy = true;
      const { id } = await s.add(look);
      await s.until(tellAt + 5 * MINUTE);
      if (how === 'remove') await s.remove(id);
      else await s.change(id, how === 'done' ? { state: 'done' } : { title: 'Car insurance' });
      s.seen.isBusy = false;
      await s.until(tellAt + 6 * MINUTE);
      expect(s.seen.started.map(({ title }) => title)).toEqual(
        how === 'name' ? ['Car insurance'] : [],
      );
      if (how === 'name') ends(s, 'Three offers.');
      await s.until(tellAt + HOUR);
      expect(s.texts()).toEqual(how === 'name' ? ['Three offers.'] : []);
    }
  });

  it('that repeats goes on, and says that it comes late', async () => {
    const s = setting(english);
    await s.add({ ...look, repeat: { every: 'day' } });
    await s.until(tellAt - 9 * MINUTE);
    ends(s, 'Three offers.');
    s.world.now = tellAt + HOUR;
    s.person.wake();
    expect(s.texts()).toEqual(['Sorry, this comes late.\n\nThree offers.']);
    await s.until(tellAt + 24 * HOUR - 9 * MINUTE);
    expect(s.seen.started).toHaveLength(2);
    expect(await s.list()).toEqual(['Insurance']);
  });
});

describe('the briefing', () => {
  const eight = Date.parse('2026-12-19T23:00:00Z');
  const on = async (s: TSetting, at = '08:00') =>
    s.request('PATCH /profile', { body: { briefing: { on: true, at } } });
  const ownList = 'It is Sunday, December 20. Nothing is set for today.';

  it('is off at first, at eight, and an entry of the agenda once it is on', async () => {
    const s = setting(english);
    expect(s.ports.profile.get().briefing).toEqual({ on: false, at: '08:00' });
    await s.until(eight + HOUR);
    expect(s.texts()).toEqual([]);
    await on(s, '07:30');
    expect(s.ports.profile.get().briefing).toEqual({ on: true, at: '07:30' });
    const [entry] = s.ports.agenda.open(5);
    expect(entry).toMatchObject({ kind: 'briefing', title: 'Morning briefing', time: '07:30' });
    const before = s.core.revs().profile;
    expect((await s.remove(entry?.id ?? '')).state).toBe('gone');
    expect(s.core.revs().profile).toBeGreaterThan(before);
    expect(s.ports.agenda.briefing()).toEqual({ on: false, at: '07:30' });
    await s.until(eight + 60 * HOUR);
    expect(s.texts()).toEqual([]);
    expect(await s.change(entry?.id ?? '', { state: 'open' })).toMatchObject({ state: 'open' });
    expect(s.ports.agenda.briefing().on).toBe(true);
  });

  it('is told as it was prepared while nothing has changed', async () => {
    const s = setting(english);
    await s.add({ kind: 'todo', title: 'Parcel', date: '2026-12-20' });
    await on(s);
    await s.until(eight - 9 * MINUTE);
    expect(s.seen.started).toMatchObject([{ kind: 'briefing', tellAt: eight }]);
    ends(s, 'A parcel today.');
    s.restart();
    await s.until(eight);
    expect(s.items).toMatchObject([
      { cause: 'briefing', text: 'A parcel today.', deliver: { urgency: 'set', at: eight } },
    ]);
  });

  const prepared = async (entry?: Parameters<TSetting['add']>[0]) => {
    const s = setting(english);
    const { id } = entry ? await s.add(entry) : { id: '' };
    await on(s);
    await s.until(eight - 9 * MINUTE);
    ends(s, 'As prepared.');
    return { s, id };
  };
  const todo = { kind: 'todo', title: 'Parcel' } as const;
  const remind = { kind: 'remind', title: 'Papers', date: '2026-12-20' } as const;

  it("is the app's own list when what it speaks of was added, changed, removed or done since", async () => {
    const changes: [Parameters<TSetting['add']>[0] | undefined, object | 'remove' | 'nothing'][] = [
      [undefined, { ...remind, time: '10:00' }],
      [undefined, { ...todo, date: '2026-12-20' }],
      [{ ...remind, time: '10:00' }, { time: '11:00' }],
      [{ ...remind, time: '10:00' }, { title: 'Tax papers' }],
      [{ ...remind, time: '10:00' }, 'remove'],
      [{ ...remind, time: '10:00' }, { state: 'done' }],
      [{ ...todo, date: '2026-12-19' }, { state: 'done' }],
      [{ ...todo, date: '2026-12-20' }, { state: 'done' }],
      // A run is told of these two as well.
      [todo, { state: 'done' }],
      [{ ...remind, date: '2026-12-21', time: '10:00' }, 'remove'],
      // Done ahead of its time, what repeats is over for that day.
      [
        { kind: 'remind', title: 'Yoga', time: '19:00', repeat: { every: 'day' } },
        { state: 'done' },
      ],
    ];
    for (const [entry, change] of changes) {
      const { s, id } = await prepared(entry);
      if (!entry) await s.add(change as object);
      else if (change === 'remove') await s.remove(id);
      else await s.change(id, change as object);
      await s.until(eight);
      expect(s.texts().at(-1), JSON.stringify(change)).toContain('It is Sunday, December 20.');
      if (entry?.title === 'Yoga') expect(s.texts().at(-1)).toBe(ownList);
    }
  });

  it("is the app's own list when a memory changed since", async () => {
    const { s } = await prepared();
    s.core.change((change) => change.touch('memory'));
    await s.until(eight);
    expect(s.texts()).toEqual([ownList]);
  });

  it('stays as it was prepared when something is told before it or changes for another day', async () => {
    const before: Parameters<TSetting['add']>[0][] = [
      { ...remind, time: '07:55' },
      { ...look, time: '07:55' },
      { kind: 'remind', title: 'Pills', time: '07:55', repeat: { every: 'day' } },
      { kind: 'appointment', title: 'Dentist', date: '2026-12-20', time: '09:00', leadMinutes: 62 },
      {
        kind: 'appointment',
        title: 'Yoga',
        time: '09:00',
        leadMinutes: 60,
        repeat: { every: 'day' },
      },
    ];
    for (const entry of before) {
      const { s } = await prepared(entry);
      await s.until(eight);
      expect(s.items.length).toBeGreaterThan(1);
      expect(s.texts(), entry.title).toContain('As prepared.');
    }
    const { s, id } = await prepared({ ...remind, date: '2026-12-24', time: '09:00' });
    await s.change(id, { time: '10:00' });
    await s.add({ ...remind, title: 'Rent', date: '2026-12-31', time: '09:00' });
    await s.until(eight);
    expect(s.texts()).toEqual(['As prepared.']);
  });

  it('keeps the turn it was made in and the memories it rests on, as a look does', async () => {
    const s = setting(english);
    const made = await s.request<{ memory: { id: string } }>('POST /memories', {
      body: { text: 'drinks no coffee', about: 'me' },
    });
    const { id } = made.body.memory;
    const linked = () => s.sql.all('SELECT * FROM memory_turns');
    await on(s);
    await s.until(eight - 9 * MINUTE);
    ends(s, 'Tea this morning.', { used: [id] });
    expect(linked()).toEqual([]);
    s.restart();
    await s.until(eight);
    expect(s.said()).toMatchObject([
      { cause: 'briefing', text: 'Tea this morning.', turn: 'own-turn', used: [id] },
    ]);
    expect(linked()).toEqual([{ memory: id, turn: 'own-turn', how: 'used' }]);
    await s.add(look);
    await s.until(tellAt + 5 * MINUTE);
    ends(s, 'A tea house.', { used: [id] });
    expect(s.said()).toMatchObject([{ cause: 'look', turn: 'own-turn', used: [id] }]);
    expect(JSON.stringify(s.sql.all('SELECT * FROM occurrences'))).not.toContain('tea house');
  });

  it('is not spoiled by a reminder of the same minute', async () => {
    const s = setting(english);
    await s.add({ kind: 'remind', title: 'Pills', date: '2026-12-20', time: '08:00' });
    await on(s);
    await s.until(eight - 9 * MINUTE);
    ends(s, 'Pills, then nothing.');
    await s.until(eight);
    expect(s.texts()).toEqual(['Your reminder for 8 a.m.: Pills.', 'Pills, then nothing.']);
  });

  it("is the app's own list when its run failed, still works, or never began", async () => {
    for (const how of ['failed', 'works', 'never'] as const) {
      const s = setting(english);
      s.seen.isBusy = how === 'never';
      await on(s);
      await s.until(eight - 9 * MINUTE);
      if (how === 'failed') ends(s, undefined);
      await s.until(eight);
      expect(s.texts()).toEqual([ownList]);
      if (how === 'works') ends(s, 'Late.');
      await s.until(eight + HOUR);
      expect(s.items).toHaveLength(1);
    }
  });

  it('holds what is left of today, what is overdue and what waits for an answer', async () => {
    const s = setting(english);
    await s.add({ kind: 'todo', title: 'Parcel', date: '2026-12-19' });
    await s.add({ kind: 'remind', title: 'Run', date: '2026-12-20', time: '06:00' });
    await s.add({ kind: 'remind', title: 'Papers', date: '2026-12-20', time: '09:00' });
    await s.add({ kind: 'remind', title: 'Rent', date: '2026-12-21', time: '09:00' });
    s.seen.waiting = 1;
    await on(s);
    await s.until(eight);
    expect(s.texts().at(-1)).toBe(
      'It is Sunday, December 20. Here is what today holds.\n- 9 a.m. Papers\n' +
        'These to-dos are past their date.\n- Parcel\nWaiting for your answer: 1.',
    );
  });

  it('that comes late is the list of now, and of a day that is over is not told', async () => {
    const s = setting(english);
    await on(s);
    s.world.now = eight + 5 * HOUR;
    s.person.wake();
    expect(s.said().map(({ text }) => text)).toEqual([`Sorry, this comes late.\n${ownList}`]);
    s.world.now = eight + 47 * HOUR;
    s.person.wake();
    expect(s.texts()).toEqual([]);
    expect(s.world.alarm).toBeGreaterThan(s.world.now);
  });

  it('stops for somebody who does not come for three weeks, says so once, and goes on with a visit', async () => {
    const s = setting(english);
    await on(s);
    await s.add({ kind: 'remind', title: 'Pills', time: '09:00', repeat: { every: 'day' } });
    const day = 24 * HOUR;
    for (let i = 0; i < 30; i += 1) {
      await s.until(eight + i * day - 5 * MINUTE);
      s.seen.isBusy = false;
    }
    const said = s.said();
    const briefings = said.filter(({ cause }) => cause === 'briefing');
    const paused = said.filter(({ cause }) => cause === 'notice');
    expect(briefings).toHaveLength(21);
    expect(paused).toHaveLength(1);
    expect(paused[0]?.text).toContain('21 days');
    expect(said.filter(({ cause }) => cause === 'reminder')).toHaveLength(29);
    expect(s.seen.started).toHaveLength(21);
    s.ports.profile.visited();
    await s.until(eight + 30 * day);
    expect(s.said().map(({ cause }) => cause)).toContain('briefing');
  });

  it('comes also when the person went to another zone and back since it was prepared', async () => {
    const s = setting(english);
    await on(s);
    await s.until(eight - 9 * MINUTE);
    ends(s, 'Nothing today.');
    for (const zone of ['Europe/Berlin', 'Asia/Seoul'])
      await s.request('PATCH /profile', { body: { zone } });
    await s.until(eight);
    expect(s.texts()).toEqual([ownList]);
    const ids = s.seen.started.map(({ occurrence }) => occurrence);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('moves with the clock of the person', async () => {
    const s = setting(english);
    await on(s);
    await s.until(eight - 9 * MINUTE);
    await s.request('PATCH /profile', { body: { zone: 'Europe/Berlin' } });
    ends(s, 'Prepared for elsewhere.');
    await s.until(eight + 7 * HOUR);
    expect(s.texts()).toEqual([]);
    await s.until(eight + 8 * HOUR);
    expect(s.texts()).toEqual([ownList]);
  });
});
