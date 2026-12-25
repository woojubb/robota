import { describe, expect, it } from 'vitest';

import { LIMITS } from '../../../shared/contract';
import { counted } from '../../__tests__/counted';
import { HOUR, MINUTE, setting } from './setting';

const papers = { kind: 'remind', title: 'Tax papers', date: '2026-12-20', time: '09:00' } as const;
const vitamins = { ...papers, title: 'Vitamins', repeat: { every: 'day' } } as const;
const english = { locale: 'en' } as const;

describe('a reminder', () => {
  it('comes at its time, once, with the time it was set for and the buttons to answer', async () => {
    const s = setting(english);
    const { id } = await s.add(papers);
    await s.until('2026-12-19T23:59:59Z');
    expect(s.texts()).toEqual([]);
    await s.until('2026-12-20T00:00:00Z');
    const at = Date.parse('2026-12-20T00:00:00Z');
    expect(s.items).toMatchObject([
      {
        who: 'assistant',
        cause: 'reminder',
        text: 'Your reminder for 9 a.m.: Tax papers.',
        cards: [{ kind: 'entry', id }],
        deliver: { urgency: 'set', at },
      },
    ]);
    expect(s.buttons()).toEqual(['done', 'hour', 'tomorrow']);
    expect(s.ports.agenda.view(id)).not.toHaveProperty('speaksAt');
    await s.until('2026-12-25T00:00:00Z');
    expect(s.items).toHaveLength(1);
  });

  it('is told once by an alarm that rings early, twice, and after a restart', async () => {
    const s = setting(english);
    await s.add(vitamins);
    s.world.now = Date.parse('2026-12-19T23:59:59.990Z');
    s.person.wake();
    expect(s.texts()).toEqual([]);
    expect(s.world.alarm).toBe(Date.parse('2026-12-20T00:00:00Z'));
    s.world.now = Date.parse('2026-12-20T00:00:00Z');
    s.person.wake();
    s.person.wake();
    s.restart();
    s.person.wake();
    expect(s.texts()).toEqual(['Your reminder for 9 a.m.: Vitamins.']);
    expect(s.world.alarm).toBe(Date.parse('2026-12-21T00:00:00Z'));
  });

  it('is not told again when its occurrence says that it was, whatever the entry says', async () => {
    const s = setting(english);
    const { id } = await s.add(papers);
    const before = s.sql.all('SELECT * FROM agenda WHERE id = ?', id)[0];
    await s.until('2026-12-20T00:00:00Z');
    s.sql.run(
      'UPDATE agenda SET speaks_at = ?, speaks_of = ?, wake_at = ?',
      before?.['speaks_at'] ?? null,
      before?.['speaks_of'] ?? null,
      before?.['wake_at'] ?? null,
    );
    s.person.wake();
    expect(s.texts()).toHaveLength(1);
    expect(s.world.alarm).toBeNull();
  });

  it('leaves nothing half done when it cannot be said, keeps no other waiting, and comes a minute later', async () => {
    const s = setting(english);
    await s.add(papers);
    await s.add({ ...papers, title: 'Vitamins' });
    s.seen.breaks = 'Tax papers';
    await s.until('2026-12-20T00:00:00Z');
    expect(s.texts()).toEqual(['Your reminder for 9 a.m.: Vitamins.']);
    expect(s.sql.all("SELECT * FROM occurrences WHERE state = 'told'")).toHaveLength(1);
    expect(s.world.logs).toEqual([
      { event: 'stumbled', detail: { part: 'reminder', why: expect.any(String) as string } },
    ]);
    s.seen.breaks = undefined;
    await s.until('2026-12-20T00:01:00Z');
    expect(s.texts().at(-1)).toBe('Your reminder for 9 a.m.: Tax papers.');
  });

  it('that comes late says so from half an hour on, and which time it was meant for', async () => {
    const s = setting(english);
    const late = async (minutes: number) => {
      const { id } = await s.add(papers);
      s.world.now = Date.parse('2026-12-20T00:00:00Z') + minutes * MINUTE;
      s.person.wake();
      await s.remove(id);
      const said = s.said().map(({ text }) => text);
      s.world.now = Date.parse('2026-12-19T01:00:00Z');
      return said;
    };
    expect(await late(30)).toEqual(['Your reminder for 9 a.m.: Tax papers.']);
    expect(await late(31)).toEqual([
      'Sorry, this comes late. You wanted to hear this at 9 a.m.: Tax papers.',
    ]);
    expect(await late(25 * 60)).toEqual([
      'Sorry, this comes late. You wanted to hear this yesterday at 9 a.m.: Tax papers.',
    ]);
    expect(await late(50 * 60)).toEqual([
      'Sorry, this comes late. You wanted to hear this on Sunday, December 20 at 9 a.m.: Tax papers.',
    ]);
  });

  it('that repeats tells only the newest of the times that were missed', async () => {
    const s = setting(english);
    await s.add(vitamins);
    s.world.now = Date.parse('2026-12-22T01:00:00Z');
    s.person.wake();
    expect(s.texts()).toEqual([
      'Sorry, this comes late. You wanted to hear this at 9 a.m.: Vitamins.',
    ]);
    expect(s.world.alarm).toBe(Date.parse('2026-12-23T00:00:00Z'));
  });

  it('stays on the wall clock when the clocks change', async () => {
    const s = setting({ ...english, zone: 'America/New_York', now: '2026-10-31T00:00:00Z' });
    await s.add({ ...vitamins, date: '2026-10-31' });
    const times: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      times.push(new Date(s.world.alarm ?? 0).toISOString());
      await s.until(s.world.alarm ?? 0);
    }
    expect(times).toEqual([
      '2026-10-31T13:00:00.000Z',
      '2026-11-01T14:00:00.000Z',
      '2026-11-02T14:00:00.000Z',
    ]);
    expect(s.items).toHaveLength(3);
  });
});

describe('an appointment', () => {
  const dentist = {
    kind: 'appointment',
    title: 'Dentist',
    date: '2026-12-19',
    time: '15:00',
  } as const;

  it('is mentioned ahead with how long it still is, true also when that comes late', async () => {
    const s = setting(english);
    const wake = async (moment: string, input: object = {}) => {
      const { id } = await s.add({ ...dentist, ...input });
      s.world.now = Date.parse(moment);
      s.person.wake();
      await s.remove(id);
      s.world.now = Date.parse('2026-12-19T00:41:00Z');
      return s.said().map(({ text }) => text);
    };
    expect(await wake('2026-12-19T05:00:00Z')).toEqual(['In an hour, at 3 p.m.: Dentist.']);
    expect(await wake('2026-12-19T05:20:00Z')).toEqual(['In 40 minutes, at 3 p.m.: Dentist.']);
    expect(await wake('2026-12-19T05:45:00Z')).toEqual([
      'Sorry, this comes late. In 15 minutes, at 3 p.m.: Dentist.',
    ]);
    expect(await wake('2026-12-19T06:30:00Z')).toEqual([
      'Sorry, this comes late. This was at 3 p.m.: Dentist.',
    ]);
    const nextDay = { date: '2026-12-20', leadMinutes: 1440 };
    expect(await wake('2026-12-19T06:00:00Z', nextDay)).toEqual([
      'Coming up tomorrow at 3 p.m.: Dentist.',
    ]);
  });

  it('is put off only to before it begins', async () => {
    const s = setting(english);
    await s.add({ ...dentist, leadMinutes: 180 });
    await s.until('2026-12-19T03:00:00Z');
    expect(s.buttons()).toEqual(['done', 'hour']);
    await s.press('hour');
    expect(s.said()).toHaveLength(1);
    await s.until('2026-12-19T04:00:00Z');
    expect(s.texts()).toEqual(['In two hours, at 3 p.m.: Dentist.']);
    s.world.now = Date.parse('2026-12-19T05:30:00Z');
    expect(s.buttons()).toEqual(['done']);
    expect((await s.press('hour')).body).toMatchObject({ error: { code: 'past' } });
  });

  it('that repeats stands there until it has begun, then the next one does', async () => {
    const s = setting(english);
    await s.add({ ...dentist, title: 'Yoga', repeat: { every: 'week' } });
    await s.until('2026-12-19T05:30:00Z');
    expect(s.said()).toHaveLength(1);
    expect(s.ports.agenda.next()?.at).toBe('2026-12-19T06:00:00.000Z');
    const before = s.core.revs().agenda;
    await s.until('2026-12-19T06:00:00Z');
    expect(s.ports.agenda.next()?.at).toBe('2026-12-26T06:00:00.000Z');
    expect(s.core.revs().agenda).toBeGreaterThan(before);
    expect(s.said()).toEqual([]);
  });
});

describe('the answer to a reminder', () => {
  it('done ends what comes once', async () => {
    const s = setting(english);
    const { id } = await s.add(papers);
    await s.until('2026-12-20T00:00:00Z');
    expect((await s.press('done')).body.entry.state).toBe('done');
    expect(s.seen.refreshed).toContain(id);
    expect(s.buttons()).toEqual([]);
    expect((await s.press('done')).status).toBe(200);
    expect((await s.press('hour')).status).toBe(409);
  });

  it('in an hour tells it once more, and it can be answered again', async () => {
    const s = setting(english);
    await s.add(papers);
    await s.until('2026-12-20T00:10:00Z');
    expect((await s.press('hour')).body.entry).toMatchObject({
      state: 'open',
      at: '2026-12-20T01:10:00.000Z',
      speaksAt: '2026-12-20T01:10:00.000Z',
    });
    expect(s.buttons()).toEqual(['done']);
    s.said();
    s.restart();
    await s.until('2026-12-20T01:10:00Z');
    s.person.wake();
    expect(s.texts()).toEqual(['Once more, as you asked: Tax papers.']);
    expect(s.items[0]?.deliver).toEqual({
      urgency: 'set',
      at: Date.parse('2026-12-20T01:10:00Z'),
    });
    expect(s.buttons()).toEqual(['done', 'hour', 'tomorrow']);
  });

  it('tomorrow means the same time on the clock, also on the day the clocks change', async () => {
    const s = setting({ ...english, zone: 'Europe/Berlin', now: '2026-10-24T05:00:00Z' });
    await s.add({ ...papers, date: '2026-10-24' });
    await s.until('2026-10-24T07:30:00Z');
    expect((await s.press('tomorrow')).body.entry.at).toBe('2026-10-25T08:00:00.000Z');
    s.said();
    await s.until('2026-10-25T08:00:00Z');
    expect(s.texts()).toEqual(['Once more, as you asked: Tax papers.']);
  });

  it('ends with the entry: finished, removed or given another time, nothing that was put off comes', async () => {
    for (const end of ['done', 'remove', 'move'] as const) {
      const s = setting(english);
      const { id } = await s.add(papers);
      await s.until('2026-12-20T00:00:00Z');
      await s.press('hour');
      s.said();
      if (end === 'done') await s.change(id, { state: 'done' });
      if (end === 'remove') await s.remove(id);
      if (end === 'move') await s.change(id, { date: '2026-12-22', time: '09:00' });
      await s.until('2026-12-21T12:00:00Z');
      expect(s.texts()).toEqual([]);
    }
  });

  it('stays when only the name changes, and comes back with a removal that is taken back', async () => {
    const s = setting(english);
    const { id } = await s.add(papers);
    await s.until('2026-12-20T00:00:00Z');
    await s.press('tomorrow');
    s.said();
    await s.change(id, { title: 'Papers' });
    await s.remove(id);
    await s.change(id, { state: 'open' });
    await s.until('2026-12-21T00:00:00Z');
    expect(s.texts()).toEqual(['Once more, as you asked: Papers.']);
  });

  it('can be spoken too: a new time counts from where it was put off to', async () => {
    const s = setting(english);
    const { id } = await s.add(papers);
    await s.until('2026-12-20T00:00:00Z');
    await s.press('tomorrow');
    expect(await s.change(id, { time: '11:00' })).toMatchObject({ at: '2026-12-21T02:00:00.000Z' });
  });
});

describe('the answer to a reminder that repeats', () => {
  it('has no tomorrow, and done ends this time only', async () => {
    const s = setting(english);
    const { id } = await s.add(vitamins);
    await s.until('2026-12-20T00:00:00Z');
    expect(s.buttons()).toEqual(['done', 'hour']);
    expect((await s.press('tomorrow')).status).toBe(400);
    expect((await s.press('done')).body.entry).toMatchObject({
      state: 'open',
      at: '2026-12-21T00:00:00.000Z',
    });
    expect(s.buttons()).toEqual([]);
    s.said();
    await s.until('2026-12-21T00:00:00Z');
    expect(s.texts()).toHaveLength(1);
    expect(s.ports.agenda.view(id)?.state).toBe('open');
  });

  it('drops an hour that would end at or after its own next time', async () => {
    const s = setting(english);
    await s.add(vitamins);
    await s.until('2026-12-20T23:00:00Z');
    expect(s.buttons()).toEqual(['done']);
    expect((await s.press('hour')).body.entry.speaksAt).toBe('2026-12-21T00:00:00.000Z');
    s.said();
    await s.until('2026-12-21T04:00:00Z');
    expect(s.texts()).toEqual(['Your reminder for 9 a.m.: Vitamins.']);
  });

  it('is put off by an hour and goes on as before', async () => {
    const s = setting(english);
    await s.add(vitamins);
    await s.until('2026-12-20T00:00:00Z');
    expect((await s.press('hour')).body.entry.at).toBe('2026-12-20T01:00:00.000Z');
    await s.until('2026-12-21T12:00:00Z');
    expect(s.texts()).toEqual([
      'Your reminder for 9 a.m.: Vitamins.',
      'Once more, as you asked: Vitamins.',
      'Your reminder for 9 a.m.: Vitamins.',
    ]);
  });

  it('tells only the newest when the hour and the next day were both missed', async () => {
    const s = setting(english);
    await s.add(vitamins);
    await s.until('2026-12-20T00:00:00Z');
    await s.press('hour');
    s.said();
    s.world.now = Date.parse('2026-12-22T00:05:00Z');
    s.person.wake();
    s.person.wake();
    expect(s.texts()).toEqual(['Your reminder for 9 a.m.: Vitamins.']);
  });

  it('belongs to the latest reminder: an older one has no buttons', async () => {
    const s = setting(english);
    const { id } = await s.add(vitamins);
    await s.until('2026-12-20T00:00:00Z');
    const [first] = s.said();
    const card = first?.cards?.[0];
    const older = card?.kind === 'entry' ? (card.occurrence ?? '') : '';
    await s.until('2026-12-21T00:00:00Z');
    expect(s.ports.agenda.card(id, older)).toMatchObject({ occurrence: older, answers: [] });
    expect((await s.press('hour', older)).status).toBe(409);
    expect((await s.press('hour', 'nothing')).status).toBe(404);
    expect((await s.press('never')).status).toBe(400);
  });
});

describe('a full agenda', () => {
  it('is read only where something is due', async () => {
    const s = setting(english);
    for (let i = 0; i < 299; i += 1)
      await s.add({
        ...papers,
        title: `Entry ${i}`,
        date: '2027-01-01',
        time: `${String(i % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
        ...(i % 3 === 0 ? { repeat: { every: 'week' } as const } : {}),
      });
    await s.add(papers);
    const plans: string[] = [];
    const all = s.sql.all.bind(s.sql);
    const asked = new Map<string, (string | number | null)[]>();
    s.sql.all = (statement, ...params) => {
      if (/agenda|occurrences/u.test(statement)) asked.set(statement, params);
      return all(statement, ...params);
    };
    await s.until('2026-12-20T00:00:00Z');
    s.ports.agenda.next();
    expect(s.texts()).toEqual(['Your reminder for 9 a.m.: Tax papers.']);
    for (const [statement, params] of asked)
      if (!statement.startsWith('INSERT'))
        for (const step of all(`EXPLAIN QUERY PLAN ${statement}`, ...params))
          plans.push(String(step['detail']));
    const reads = plans.filter((plan) => /\b(?:agenda|occurrences)\b/u.test(plan));
    expect(reads.length).toBeGreaterThan(5);
    expect(reads.filter((plan) => !plan.startsWith('SEARCH'))).toEqual([]);
  });

  it('costs no more for each that is due than a short one, and is listed at one reading', async () => {
    /** What is asked to tell those that are due, and then to list these and the later ones. */
    const work = async (due: number, later: number) => {
      const s = setting(english);
      for (let i = 0; i < due; i += 1) await s.add({ ...vitamins, title: `Entry ${i}` });
      for (let i = 0; i < later; i += 1)
        await s.add({ ...papers, title: `Later ${i}`, date: '2027-01-01' });
      const asked = counted(s.sql);
      s.world.now = Date.parse('2026-12-20T00:00:00Z');
      s.person.wake();
      const told = asked();
      expect(s.items).toHaveLength(due);
      expect(await s.list()).toHaveLength(due + later);
      return { told, listed: asked() };
    };
    const one = await work(1, 0);
    const two = await work(2, 0);
    const more = LIMITS.entries - 1;
    const full = await work(1 + more, 0);
    for (const what of ['statements', 'rows'] as const)
      expect(full.told[what]).toBeLessThanOrEqual(
        one.told[what] + more * (two.told[what] - one.told[what]),
      );
    expect(full.listed).toEqual({ ...one.listed, rows: one.listed.rows + more });
    expect((await work(1, more)).told).toEqual(one.told);
  });
});

describe('the download', () => {
  it('has every entry and when it was told', async () => {
    const s = setting(english);
    await s.add(papers);
    await s.until('2026-12-20T00:00:00Z');
    await s.until(s.world.now + HOUR);
    const { body } = await s.request<{ agenda: unknown[] }>('GET /export');
    expect(body.agenda).toMatchObject([
      { title: 'Tax papers', state: 'open', told: ['2026-12-20T00:00:00.000Z'] },
    ]);
  });
});
