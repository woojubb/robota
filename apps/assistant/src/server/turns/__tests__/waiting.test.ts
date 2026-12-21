/** The platform is away, busy or used up: the turn waits and goes on by itself, or ends and says so. */
import { describe, expect, it } from 'vitest';

import { entry, talk } from './talk';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const asks = (t: ReturnType<typeof talk>) => t.s.platform.state.requests;

describe('a turn that finds nobody', () => {
  it('waits with growing pauses, says why, and is answered when the platform is back', async () => {
    const t = talk();
    t.s.platform.state.down = true;
    await t.say('Hello');
    expect(t.turn()).toEqual({ id: t.turn()?.id, state: 'waiting', reason: 'unavailable' });
    const pauses: number[] = [];
    for (let n = 0; n < 12; n += 1) {
      const at = t.s.world.alarm ?? 0;
      pauses.push((at - t.s.world.now) / SECOND);
      await t.s.until(at);
    }
    expect(pauses).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 900, 900]);
    t.s.platform.state.down = false;
    await t.later(15 * MINUTE);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
    expect(t.turn()).toBeUndefined();
  });

  it('keeps to its pauses when more is said, and then answers all of it at once', async () => {
    const t = talk();
    t.s.platform.state.down = true;
    await t.say('In an hour, tea');
    await t.later(30 * MINUTE);
    const before = asks(t);
    await t.say('And bread');
    expect(asks(t)).toBe(before);
    t.s.platform.state.down = false;
    await t.later(15 * MINUTE);
    expect(t.seen.composed.at(-1)).toMatchObject({
      words: 'In an hour, tea\n\nAnd bread',
      at: Date.parse('2026-12-19T00:41:00Z'),
    });
    expect(await t.lines()).toHaveLength(3);
  });

  it('is composed under a fresh run id when it waited long, because it names the time', async () => {
    const t = talk();
    t.s.platform.state.refuseQuota = 9;
    await t.say('Hello');
    await t.later(HOUR);
    const clocks = t.seen.bodies.map((body) => /"instructions":"([^"]+)/u.exec(body)?.[1]);
    expect(new Set(clocks.slice(0, 7)).size).toBe(1);
    expect(clocks.at(-1)).not.toBe(clocks[0]);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
    expect(new Set(t.s.world.reserved.map(({ run }) => run)).size).toBeGreaterThan(1);
    expect(t.s.platform.runs.size).toBe(0);
  });

  it('is never two runs when the first did arrive and only its answer was lost', async () => {
    const t = talk();
    const { fetch } = t.s;
    t.s.fetch = async (input, init) => {
      await fetch(input, init);
      throw new TypeError('network down');
    };
    await t.say('Hello');
    await t.later(10 * MINUTE);
    expect(t.turn()).toMatchObject({ state: 'waiting' });
    t.s.fetch = fetch;
    await t.later(15 * MINUTE);
    expect(t.s.platform.state.putCalls).toBeGreaterThan(1);
    expect(t.s.world.settled).toHaveLength(1);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
  });

  it('does not send a request again that could hold a memory deleted since', async () => {
    const t = talk();
    t.s.platform.state.refuseQuota = 1;
    await t.say('Hello');
    t.s.core.change((change) => change.touch('memory'));
    await t.later(MINUTE);
    const sent = t.seen.composed.length;
    expect(sent).toBe(4);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
  });

  it('fences a delayed old submission before composing under a new run id', async () => {
    const t = talk();
    const fetch = t.s.fetch;
    let first:
      { input: Parameters<typeof fetch>[0]; init: Parameters<typeof fetch>[1] } | undefined;
    let lateStatus: number | undefined;
    t.s.fetch = async (input, init) => {
      if (init?.method !== 'PUT') return fetch(input, init);
      if (!first) {
        first = { input, init };
        throw new TypeError('The first submission was delayed before admission');
      }
      if (init.body === first.init?.body)
        throw new TypeError('The original request is still delayed');
      if (lateStatus === undefined) lateStatus = (await fetch(first.input, first.init)).status;
      return fetch(input, init);
    };
    await t.post('Hello');
    await t.s.calm();
    const oldRun = String(t.rows('turns')[0]?.['run']);
    expect(t.s.platform.runs.has(oldRun)).toBe(false);

    t.s.world.now += 3 * MINUTE;
    t.s.person.wake();
    await t.s.calm();

    expect(lateStatus).toBe(409);
    expect(t.rows('turns')[0]?.['run']).not.toBe(oldRun);
    expect(t.s.world.settled).toContainEqual({ run: oldRun, units: 0, searches: 0 });
    expect(t.s.platform.runs.has(oldRun)).toBe(false);
    expect(t.rows('drops')).toEqual([]);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
  });

  it('waits when the amount of the day is used up, here or on the platform', async () => {
    const t = talk();
    t.s.world.dayUsed = true;
    await t.say('Hello');
    expect(t.turn()).toMatchObject({ state: 'waiting', reason: 'service_daily_limit' });
    expect(t.seen.bodies).toEqual([]);
    t.s.world.dayUsed = false;
    await t.later(2 * SECOND);
    expect(await t.lines()).toHaveLength(2);

    const platform = talk();
    const resetsAt = new Date(platform.s.world.now + 10 * MINUTE).toISOString();
    Object.assign(platform.s.platform.state, {
      refuseQuota: Infinity,
      quota: { reason: 'project-units', resetsAt },
    });
    await platform.say('Hello');
    expect(platform.turn()).toMatchObject({ state: 'waiting', reason: 'service_daily_limit' });
    await platform.later(9 * MINUTE);
    platform.s.platform.state.refuseQuota = 0;
    await platform.later(MINUTE);
    expect(await platform.lines()).toHaveLength(2);
  });

  it('waits for the next day when this one is used up, and has its twelve hours from then', async () => {
    const midnight = Date.parse('2026-12-20T00:00:00Z');
    for (const where of ['service', 'platform']) {
      const t = talk();
      if (where === 'service') t.s.world.dayUsed = true;
      else
        Object.assign(t.s.platform.state, {
          refuseQuota: Infinity,
          quota: { reason: 'project-units', resetsAt: new Date(midnight).toISOString() },
        });
      await t.say('Hello');
      await t.s.until(midnight - 1);
      expect(t.turn()).toMatchObject({ state: 'waiting', reason: 'service_daily_limit' });
      t.s.world.dayUsed = false;
      t.s.platform.state.refuseQuota = 0;
      t.s.platform.state.down = true;
      await t.s.until(midnight + 12 * HOUR - 1);
      expect(t.turn()).toMatchObject({ state: 'waiting', reason: 'unavailable' });
      await t.s.until(midnight + 12 * HOUR);
      expect(t.turn()).toMatchObject({ state: 'failed' });
    }
  });

  it('is asked again the moment the day starts over', async () => {
    const t = talk({ now: '2026-12-19T14:00:00Z' });
    t.s.world.dayUsed = true;
    await t.say('Hello');
    await t.s.until('2026-12-19T23:59:59.999Z');
    t.s.world.dayUsed = false;
    await t.s.until('2026-12-20T00:00:00Z');
    expect(await t.lines()).toHaveLength(2);
  });

  it('is given up after twelve hours, and the person learns it', async () => {
    const t = talk({ locale: 'en' });
    t.s.platform.state.down = true;
    await t.say('Hello');
    await t.later(11 * HOUR + 59 * MINUTE);
    expect(t.turn()).toMatchObject({ state: 'waiting' });
    await t.later(MINUTE);
    expect(t.turn()).toMatchObject({ state: 'failed', reason: 'unavailable' });
    expect((await t.items()).at(-1)).toMatchObject({ cause: 'notice' });
    expect(t.seen.announced).toHaveLength(1);
    t.s.platform.state.down = false;
    await t.later(HOUR);
    expect(t.s.world.settled).toMatchObject([{ units: 0, searches: 0 }]);
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.rows('drops')).toEqual([]);
  });

  it('leaves another request under its id alone, and asks under a new one', async () => {
    const t = talk();
    const { fetch } = t.s;
    t.s.fetch = async (input, init) => {
      t.s.fetch = fetch;
      await fetch(input, { ...init, body: String(init?.body).replace('Hello', 'Goodbye') });
      return fetch(input, init);
    };
    await t.say('Hello');
    expect(t.turn()).toMatchObject({ state: 'waiting' });
    await t.later(MINUTE);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
    expect(new Set(t.s.world.settled.map(({ run }) => run)).size).toBe(2);
    expect(t.s.platform.runs.size).toBe(1);
  });

  it('is not repeated when the platform says that the request is wrong', async () => {
    const t = talk();
    t.s.ports.agent.compose = () => ({
      request: { input: '' }, companionAliases: [], refs: '{}', units: 1, searches: 0,
    });
    await t.say('Hello');
    expect(t.turn()).toMatchObject({ state: 'failed', reason: 'unavailable' });
    expect(t.seen.bodies).toHaveLength(1);
    await t.later(HOUR);
    expect(t.seen.bodies).toHaveLength(1);
    expect(t.s.world.settled).toMatchObject([{ units: 0, searches: 0 }]);
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.rows('drops')).toEqual([]);
  });
});

describe('the answer to a tool', () => {
  it('waits for a busy platform without carrying the tool out again', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ calls: [entry('tax')] }, { output: 'Saved.' }];
    t.s.platform.state.refuseAnswerQuotaTimes = 3;
    await t.say('Tax tomorrow');
    expect(t.turn()).toMatchObject({ state: 'waiting' });
    await t.later(MINUTE);
    expect(t.effects()).toEqual(['tax']);
    expect(await t.lines()).toContain('assistant: Saved.');
  });

  it('that came too late goes by what the platform says then', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ calls: [entry('tax')] }, { output: 'Saved.' }];
    t.s.platform.state.onAnswer = (id) => void t.s.platform.state.expired.add(id);
    await t.say('Tax tomorrow');
    await t.later(MINUTE);
    expect(t.turn()).toBeUndefined();
    expect((await t.items()).at(-1)).toMatchObject({ cards: [{ kind: 'entry' }] });
  });

  it('that was taken although its receipt was lost is not a second one', async () => {
    const t = talk();
    t.s.platform.state.script = () => [
      { calls: [entry('tax')] },
      { pause: true },
      { output: 'Saved.' },
    ];
    const { fetch } = t.s;
    t.s.fetch = async (input, init) => {
      const answer = await fetch(input, init);
      if (!String(input).endsWith('/answer')) return answer;
      t.s.fetch = fetch;
      throw new TypeError('network down');
    };
    await t.say('Tax tomorrow');
    await t.later(5 * SECOND);
    t.s.platform.resume(t.run().id);
    await t.later(MINUTE);
    expect(t.effects()).toEqual(['tax']);
    expect(await t.lines()).toContain('assistant: Saved.');
  });
});

describe('what is left of a run', () => {
  it('is reported and deleted until that is certain', async () => {
    const t = talk();
    const { settle } = t.s.host.service;
    t.s.host.service.settle = () => Promise.reject(new Error('away'));
    await t.say('Hello');
    expect(await t.lines()).toHaveLength(2);
    expect(t.s.platform.runs.size).toBe(1);
    t.s.host.service.settle = settle;
    t.s.restart();
    const { platform } = t.s.host;
    const deleteRun = platform.deleteRun.bind(platform);
    let refused = 2;
    platform.deleteRun = (id) =>
      (refused -= 1) >= 0
        ? Promise.resolve({ deleted: 0, stopping: 1, more: false })
        : deleteRun(id);
    await t.later(5 * MINUTE);
    expect(t.s.world.settled).toHaveLength(1);
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.rows('drops')).toEqual([]);
  });

  it('does not hold up the next answer', async () => {
    const t = talk();
    t.s.host.service.settle = () => new Promise(() => undefined);
    await t.post('One');
    await t.post('Two', 'message-two');
    await expect.poll(() => t.lines()).toContain('assistant: Hello.');
  });
});
