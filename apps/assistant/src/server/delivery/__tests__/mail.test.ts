import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS } from '../../../shared/contract';
import type { TMailAnswer } from '../../person/ports';
import { HOUR, MINUTE, SECOND, setting } from './conversation';

// 09:00 in the person's morning.
const NOW = Date.parse('2026-12-20T00:00:00Z');
const at = { now: '2026-12-20T00:00:00Z' };

describe('a reminder nobody saw', () => {
  it('goes out by mail after three minutes, once', async () => {
    const { s, world, subscribe, tell } = setting(at);
    await subscribe();
    tell('Tax papers.', NOW);
    await s.until(NOW + 3 * MINUTE - SECOND);
    expect([world.pushed.length, world.mailed.length]).toEqual([1, 0]);
    await s.until(NOW + 3 * MINUTE);
    expect(world.mailed).toHaveLength(1);
    await s.until(NOW + 24 * HOUR);
    expect([world.pushed.length, world.mailed.length]).toEqual([1, 1]);
  });

  it('is said with the set time, the way to the page and the way to stop', async () => {
    const { s, world, tell } = setting({ ...at, locale: 'en' });
    tell('Time for the <tax> papers.', NOW);
    await s.until(NOW + SECOND);
    const [mail] = world.mailed;
    expect(mail).toMatchObject({
      kind: 'reminder',
      to: 'jiwoo@example.com',
      subject: '[Desk] 9:00 AM · Time for the <tax> papers.',
    });
    for (const part of [
      'This was set for Sunday, December 20, 9:00 AM.',
      'Time for the <tax> papers.',
      'https://desk.test/app',
      'https://desk.test/stop/reminders/jiwoo@example.com',
    ])
      expect(mail?.text).toContain(part);
  });

  it('goes out at once when there is no device', async () => {
    const { s, world, tell } = setting(at);
    tell('Tax papers.', NOW);
    await s.until(NOW);
    expect(world.mailed).toHaveLength(1);
  });

  it('stays here when the person wants no such mails', async () => {
    const { s, world, items, subscribe, tell } = setting(at);
    await subscribe();
    await s.request('PATCH /profile', { body: { mailReminders: false } });
    tell('Tax papers.', NOW);
    await s.until(NOW + HOUR);
    expect([world.pushed.length, world.mailed.length]).toEqual([1, 0]);
    expect(items.some(({ undelivered }) => undelivered)).toBe(false);
    expect(world.alarm).toBeNull();
  });
});

it('a shown notification is a delivery, and a visit', async () => {
  const { s, world, subscribe, tell, shown } = setting(at);
  await subscribe();
  const pos = tell('Tax papers.', NOW);
  await s.until(NOW + MINUTE);
  await shown(pos);
  expect(s.ports.profile.lastVisit()).toBe(NOW + MINUTE);
  await s.until(NOW + HOUR);
  expect(world.mailed).toEqual([]);
  for (const body of [{}, { pos: '2' }, { pos: 0 }, { pos: 1.5 }])
    expect((await s.request('POST /shown', { body })).status).toBe(400);
});

it('a notification that was shown says nothing about another one', async () => {
  const { s, world, subscribe, tell, shown } = setting(at);
  await subscribe();
  tell('The first.', NOW);
  await shown(tell('The second.', NOW));
  await s.until(NOW + HOUR);
  expect(world.mailed).toHaveLength(1);
  expect(world.mailed[0]?.text).toContain('The first.');
});

describe('the limits of a day', () => {
  it('stop the mails of one person and leave a mark', async () => {
    const { s, world, items, tell } = setting(at);
    for (let n = 1; n <= LIMITS.reminderMailsPerDay + 1; n += 1) tell(`Number ${n}`, NOW);
    await s.until(NOW + MINUTE);
    expect(world.mailed).toHaveLength(LIMITS.reminderMailsPerDay);
    expect(items.filter(({ undelivered }) => undelivered)).toHaveLength(1);
    await s.until(NOW + 24 * HOUR);
    tell('Tomorrow.', world.now);
    await s.until(world.now);
    expect(world.mailed).toHaveLength(LIMITS.reminderMailsPerDay + 1);
  });

  it('stop the mails of everybody and leave a mark', async () => {
    const asked: string[] = [];
    const s = setting(at);
    s.s.host.service.take = (what) => {
      asked.push(what);
      return Promise.resolve(false);
    };
    const pos = s.tell('Tax papers.', NOW);
    await s.s.until(NOW + HOUR);
    expect(asked).toEqual(['mails']);
    expect(s.world.mailed).toEqual([]);
    expect(s.items.find((one) => one.pos === pos)?.undelivered).toBe(true);
  });
});

describe('a mail service', () => {
  const run = async (...answers: TMailAnswer[]) => {
    const sent: number[] = [];
    const one = setting({
      ...at,
      host: {
        mail: () => {
          sent.push((one.world.now - NOW) / MINUTE);
          return Promise.resolve(answers[sent.length - 1] ?? 'taken');
        },
      },
    });
    let counted = 0;
    one.s.host.service.take = () => {
      counted += 1;
      return Promise.resolve(true);
    };
    one.tell('Tax papers.', NOW);
    await one.s.until(NOW + 24 * HOUR - MINUTE);
    expect(counted).toBe(1);
    expect(one.world.alarm).toBeNull();
    const { undelivered = false } = one.items.at(-1) ?? {};
    return { sent, undelivered };
  };

  it('that clearly refused for now is asked again after 1, 5 and 15 minutes', async () => {
    const sent = [0, 1, 6, 21];
    expect(await run('later', 'later', 'later')).toEqual({ sent, undelivered: false });
    expect(await run('later')).toEqual({ sent: [0, 1], undelivered: false });
    // The person has to learn that it did not reach them.
    expect(await run('later', 'later', 'later', 'later')).toEqual({ sent, undelivered: true });
  });

  it('that left the fate open is asked once more and no third time', async () => {
    expect(await run('unknown')).toEqual({ sent: [0, 1], undelivered: false });
    expect(await run('unknown', 'unknown')).toEqual({ sent: [0, 1], undelivered: false });
  });

  it('that refused for good is not asked again, and the item says so', async () => {
    expect(await run('refused')).toEqual({ sent: [0], undelivered: true });
  });
});

it('a directory that cannot be asked puts the mail off instead of losing it', async () => {
  const one = setting(at);
  let tries = 0;
  one.s.host.service.take = () => {
    tries += 1;
    return tries === 1 ? Promise.reject(new Error('down')) : Promise.resolve(true);
  };
  one.tell('Tax papers.', NOW);
  await one.s.until(NOW + HOUR);
  expect(one.world.mailed).toHaveLength(1);
  expect(one.s.core.today('mails')).toBe(1);
});

describe('another life of the object', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('still mails what was pushed and never shown', async () => {
    const { s, world, subscribe, tell } = setting(at);
    await subscribe();
    tell('Tax papers.', NOW);
    await s.until(NOW + MINUTE);
    s.restart();
    await s.until(NOW + HOUR);
    expect([world.pushed.length, world.mailed.length]).toEqual([1, 1]);
  });

  it('mails once more when nobody knows whether the first mail went out', async () => {
    let sent = 0;
    const { s, tell, ring } = setting({
      ...at,
      host: {
        mail: () => {
          sent += 1;
          return sent === 1 ? new Promise<never>(() => undefined) : Promise.resolve('taken');
        },
      },
    });
    tell('Tax papers.', NOW);
    await ring(NOW);
    s.restart();
    for (let minute = 1; minute < 60; minute += 1) await ring(NOW + minute * MINUTE);
    expect(sent).toBe(2);
  });
});
