import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS } from '../../../shared/contract';
import { endpointOf, deviceInput, MINUTE, SECOND, setting } from './conversation';
import { sayTime } from '../../messages/times';

// 09:41 in the person's morning, far from quiet hours.
const NOW = Date.parse('2026-12-19T00:41:00Z');
const NIGHT = Date.parse('2026-12-19T15:30:00Z');
const MORNING = Date.parse('2026-12-19T23:00:00Z');

describe('a device', () => {
  it('is kept once, and the oldest goes when there are too many', async () => {
    const { s, subscribe } = setting();
    expect((await subscribe('laptop')).body).toEqual({ devices: 1 });
    expect((await subscribe('laptop')).body).toEqual({ devices: 1 });
    for (let n = 1; n <= LIMITS.devices; n += 1) await subscribe(`d${n}`, `s${n}`);
    expect(s.ports.profile.get().devices).toBe(LIMITS.devices);
    const left = s.sql.all('SELECT endpoint FROM devices ORDER BY endpoint');
    expect(left.map(({ endpoint }) => endpoint)).toEqual(
      [1, 2, 3, 4, 5].map((n) => endpointOf(`d${n}`)),
    );
  });

  it('belongs to the session that subscribed it last, and ends with it', async () => {
    const { s, subscribe } = setting();
    await subscribe('laptop', 'one');
    await subscribe('laptop', 'two');
    s.person.sessionEnded('one');
    expect(s.ports.delivery.devices()).toBe(1);
    s.person.sessionEnded('two');
    expect(s.ports.delivery.devices()).toBe(0);
  });

  it('takes the place of the one its session had before', async () => {
    const { s, subscribe } = setting();
    await subscribe('old', 'one');
    expect((await subscribe('new', 'one')).body).toEqual({ devices: 1 });
    expect(s.sql.all('SELECT endpoint FROM devices')).toEqual([{ endpoint: endpointOf('new') }]);
  });

  it('can be taken back', async () => {
    const { s, subscribe } = setting();
    await subscribe('laptop');
    const gone = await s.request('DELETE /devices', { body: { endpoint: endpointOf('laptop') } });
    expect(gone.body).toEqual({ devices: 0 });
    expect((await s.request('DELETE /devices', { body: { endpoint: 7 } })).status).toBe(400);
  });

  it('is refused when nothing could be sent to it', async () => {
    const { s } = setting();
    const good = deviceInput('laptop');
    for (const body of [
      { ...good, endpoint: 'http://push.example.com/a' },
      { ...good, endpoint: 'https://127.0.0.1/a' },
      { ...good, keys: { ...good.keys, auth: 'short' } },
      { ...good, keys: null },
      { ...good, label: 'a'.repeat(200) },
      {},
    ])
      expect((await s.request('PUT /devices', { body })).status).toBe(400);
    expect(s.ports.delivery.devices()).toBe(0);
  });
});

describe('a notification', () => {
  it('goes to every device at once, names the set time, and rings in quiet hours', async () => {
    const { s, world, subscribe, remind } = setting();
    await subscribe('laptop', 'one');
    await subscribe('desktop', 'two');
    remind(NIGHT, 'Take the pill.');
    await s.until(NIGHT);
    expect(world.pushed.map(({ device }) => device.label).sort()).toEqual(['desktop', 'laptop']);
    const { message } = world.pushed[0] ?? {};
    expect(message?.body).toBe('Take the pill.');
    expect(message?.title).toBe(`Desk \u00B7 ${sayTime('00:30', 'ko')}`);
    expect(message?.pos).toBe(2);
    await s.until(NIGHT + 2 * MINUTE);
    expect(world.pushed).toHaveLength(2);
  });

  it('says the day too when the time it was set for is long gone', async () => {
    const { s, world, subscribe, tell } = setting({ locale: 'en' });
    await subscribe();
    tell('Tax papers.', NOW - 24 * 60 * MINUTE);
    await s.until(NOW);
    expect(world.pushed[0]?.message.title).toBe('Desk · Friday, December 18 at 9:41 a.m.');
  });

  it('holds back what the assistant says by itself until quiet hours end, and then says it once', async () => {
    const { s, world, subscribe, tell } = setting({ locale: 'en' });
    await subscribe();
    await s.until(NIGHT);
    tell('The first answer.');
    tell('The second answer.');
    const newest = tell('The third answer.');
    await s.until(MORNING - SECOND);
    expect(world.pushed).toEqual([]);
    await s.until(MORNING);
    expect(world.pushed.map(({ message }) => message)).toEqual([
      { title: 'Desk', body: 'The third answer.\nAnd 2 more.', pos: newest },
    ]);
    await s.until(MORNING + 60 * MINUTE);
    expect(world.pushed).toHaveLength(1);
    expect(world.mailed).toEqual([]);
  });

  it('of something long is short enough to send', async () => {
    const { s, world, subscribe, tell } = setting();
    await subscribe();
    tell('a'.repeat(5_000), NOW);
    await s.until(NOW);
    expect([...(world.pushed[0]?.message.body ?? '')].length).toBeLessThanOrEqual(300);
  });

  it('is not sent for words that were removed in the meantime', async () => {
    const { s, world, subscribe, tell, items } = setting();
    await subscribe();
    await s.until(NIGHT);
    const pos = tell('An answer.');
    const item = items.find((one) => one.pos === pos);
    if (item) Object.assign(item, { who: 'gone', text: '' });
    await s.until(MORNING);
    expect(world.pushed).toEqual([]);
  });
});

describe('what the push service says', () => {
  it('drops a device that is gone, and mails at once when it was the only one', async () => {
    const { s, world, subscribe, tell } = setting();
    await subscribe();
    world.pushAnswer = 'gone';
    tell('Tax papers.', NOW);
    await s.until(NOW);
    expect(s.ports.profile.get().devices).toBe(0);
    expect(world.mailed).toHaveLength(1);
  });

  it('is asked again when it was busy, until somebody has the notification', async () => {
    const { s, world, subscribe, tell } = setting();
    await subscribe();
    world.pushAnswer = 'later';
    tell('An answer.');
    await s.until(NOW);
    expect(world.pushed).toHaveLength(1);
    world.pushAnswer = 'taken';
    await s.until(NOW + 60 * MINUTE);
    expect(world.pushed).toHaveLength(2);
    expect(new Set(world.pushed.map(({ message }) => message.pos)).size).toBe(1);
  });

  it('stays busy: what the assistant said by itself is given up, a reminder is mailed', async () => {
    const { s, world, subscribe, tell } = setting();
    await subscribe();
    world.pushAnswer = 'later';
    tell('An answer.');
    const own = world.pushed.length;
    await s.until(NOW + 60 * MINUTE);
    expect(world.pushed.length - own).toBe(4);
    expect(world.mailed).toEqual([]);
    tell('Tax papers.', world.now);
    await s.until(world.now + 3 * MINUTE);
    expect(world.mailed).toHaveLength(1);
  });
});

describe('a visible page', () => {
  it('that read the answer is all that is needed', async () => {
    const { s, world, subscribe, tell } = setting();
    await subscribe();
    s.ports.delivery.looking('session-1', NOW + 25 * SECOND);
    expect(s.ports.delivery.isLooking()).toBe(true);
    tell('An answer.');
    await s.until(NOW + 5 * SECOND);
    s.ports.delivery.looking('session-1', NOW + 30 * SECOND);
    await s.until(NOW + 60 * MINUTE);
    expect(world.pushed).toEqual([]);
    expect(s.ports.delivery.isLooking()).toBe(false);
  });

  it('that says it showed a reminder keeps both the notification and the mail back', async () => {
    const { s, world, subscribe, tell, shown } = setting();
    await subscribe();
    s.ports.delivery.looking('session-1', NOW + 25 * SECOND);
    const pos = tell('Tax papers.', NOW);
    await s.until(NOW + SECOND);
    expect((await shown(pos)).status).toBe(200);
    await s.until(NOW + 60 * MINUTE);
    expect([world.pushed, world.mailed]).toEqual([[], []]);
  });

  it('that was closed in that moment does not keep a reminder or an answer', async () => {
    const { s, world, subscribe, tell } = setting();
    await subscribe();
    s.ports.delivery.looking('session-1', NOW + 25 * SECOND);
    tell('Tax papers.', NOW);
    tell('An answer.');
    await s.until(NOW + 9 * SECOND);
    expect(world.pushed).toEqual([]);
    await s.until(NOW + 10 * SECOND);
    expect(world.pushed).toHaveLength(2);
  });
});

describe('a push service that never answers', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('holds up neither the next reminder nor its own mail', async () => {
    let asked = 0;
    const push = () => {
      asked += 1;
      return new Promise<never>(() => undefined);
    };
    const { s, world, items, subscribe, remind, ring } = setting({ host: { push } });
    await subscribe();
    remind(NOW + MINUTE, 'The first.');
    await ring(NOW + MINUTE);
    expect(asked).toBe(1);
    // Nothing has ended yet, and the next one is told at its own time.
    remind(NOW + 2 * MINUTE, 'The second.');
    await ring(NOW + 2 * MINUTE);
    expect(items.at(-1)).toMatchObject({ text: 'The second.', at: '2026-12-19T00:43:00.000Z' });
    expect(asked).toBeGreaterThanOrEqual(2);

    for (let minute = 3; minute < 8; minute += 1) {
      await vi.advanceTimersByTimeAsync(MINUTE);
      await ring(NOW + minute * MINUTE);
      await ring(NOW + minute * MINUTE);
    }
    expect(world.mailed.map(({ text }) => /The (?:first|second)\./u.exec(text)?.[0])).toEqual([
      'The first.',
      'The second.',
    ]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await s.calm();
  });

  it('is asked again by another life of the object, about the same notification', async () => {
    const asked: number[] = [];
    const { s, subscribe, tell, ring } = setting({
      host: {
        push: (_device, { pos }) => {
          asked.push(pos);
          return asked.length === 1
            ? new Promise<never>(() => undefined)
            : Promise.resolve('taken');
        },
      },
    });
    await subscribe();
    const pos = tell('An answer.');
    await ring(NOW);
    s.restart();
    await ring(NOW + MINUTE);
    expect(asked).toEqual([pos, pos]);
    await ring(NOW + 60 * MINUTE);
    expect(asked).toHaveLength(2);
  });
});
