/** The assistant's own lane, and leaving. */
import { PlatformApiError } from '@robota-sdk/agent-platform/client';
import { describe, expect, it } from 'vitest';

import { LIMITS } from '../../../shared/contract';
import type { IOwnWork } from '../../person/ports';
import { recall, talk } from './talk';

const MINUTE = 60_000;

const look = (t: ReturnType<typeof talk>, occurrence = 'occurrence-1'): IOwnWork => ({
  occurrence,
  kind: 'look',
  title: 'Compare three insurances',
  tellAt: t.s.world.now + 20 * MINUTE,
});

describe("a run of the assistant's own", () => {
  it('gives its outcome to who asked for it, and puts nothing into the conversation', async () => {
    const t = talk();
    t.s.platform.state.script = () => [
      { calls: [recall] },
      { output: 'Three found [m2].', units: 90 },
    ];
    const work = look(t);
    expect(t.s.ports.turns.startOwn(work)).toBe(true);
    expect(t.s.ports.turns.view()).toBeUndefined();
    await t.s.calm();
    const turn = t.rows('turns')[0]?.['id'];
    expect(t.seen.ended).toEqual([['occurrence-1', { text: 'Three found.', turn, used: ['m2'] }]]);
    expect(t.seen.links).toEqual([]);
    expect(t.seen.composed[0]).toMatchObject({ words: work.title, own: work });
    expect(t.s.world.reserved).toMatchObject([{ lane: 'own' }]);
    expect(t.s.core.today('units')).toBe(90);
    expect(await t.items()).toEqual([]);
    expect(t.s.platform.runs.size).toBe(0);
  });

  it('is one at a time and one for each occurrence, and nobody waits for it', async () => {
    const t = talk();
    t.s.platform.state.script = ({ input }) =>
      input.startsWith('Compare') ? [{ pause: true }, { output: 'Found.' }] : [{ output: 'Yes.' }];
    t.s.ports.turns.startOwn(look(t));
    await t.s.calm();
    const run = t.run().id;
    expect(t.s.ports.turns.startOwn(look(t, 'occurrence-2'))).toBe(false);
    expect(t.s.ports.turns.startOwn(look(t))).toBe(true);
    await t.say('Are you there?');
    expect(await t.lines()).toContain('assistant: Yes.');
    t.s.platform.resume(run);
    await t.later(MINUTE);
    expect(t.s.ports.turns.startOwn(look(t))).toBe(true);
    await t.s.calm();
    expect(t.seen.ended).toHaveLength(1);
    expect(t.s.platform.state.putCalls).toBe(2);
  });

  it('leaves the lane free for the next one when its outcome is told', async () => {
    const started: boolean[] = [];
    const t: ReturnType<typeof talk> = talk({
      ports: {
        own: {
          ended: ({ occurrence }) => {
            if (occurrence === 'occurrence-1')
              started.push(t.s.ports.turns.startOwn(look(t, 'occurrence-2')));
          },
        },
      },
    });
    t.s.ports.turns.startOwn(look(t));
    await t.s.calm();
    expect(started).toEqual([true]);
    expect(t.s.platform.state.putCalls).toBe(2);
  });

  it('goes on after the object was lost', async () => {
    const t = talk();
    t.s.ports.turns.startOwn(look(t));
    t.s.restart();
    await t.later(MINUTE);
    expect(t.seen.ended).toMatchObject([['occurrence-1', { text: 'Hello.' }]]);
  });

  it('that failed, or takes much too long, says so', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ fail: 'failed' }];
    t.s.ports.turns.startOwn(look(t));
    await t.s.calm();
    t.s.platform.state.down = true;
    t.s.ports.turns.startOwn(look(t, 'occurrence-2'));
    await t.later(39 * MINUTE);
    expect(t.seen.ended).toHaveLength(1);
    await t.later(MINUTE);
    expect(t.seen.ended).toEqual([
      ['occurrence-1', { failed: 'unavailable' }],
      ['occurrence-2', { failed: 'unavailable' }],
    ]);
    expect(await t.items()).toEqual([]);
  });

  it('waits for the next day no longer than for anything else', async () => {
    const t = talk();
    t.s.world.dayUsed = true;
    t.s.ports.turns.startOwn(look(t));
    await t.later(40 * MINUTE);
    expect(t.seen.ended).toEqual([['occurrence-1', { failed: 'service_daily_limit' }]]);
  });

  it("does not go past the person's day", async () => {
    const t = talk();
    t.s.core.countToday('units', LIMITS.unitsPerDay);
    t.s.ports.turns.startOwn(look(t));
    await t.s.calm();
    expect(t.seen.ended).toEqual([['occurrence-1', { failed: 'person_daily_limit' }]]);
    expect(t.seen.bodies).toEqual([]);
  });

  it('shares the searches of the day with an answer under way', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }];
    t.s.core.countToday('searches', LIMITS.searchesPerDay - 3);
    await t.say('Tea houses');
    t.s.ports.turns.startOwn(look(t));
    await t.s.calm();
    expect(t.seen.composed.at(-1)?.searches).toBe(1);
  });
});

describe('leaving', () => {
  /** Until nothing is left it is asked again after a while, in another life of the object. */
  async function gone(t: ReturnType<typeof talk>, first: boolean): Promise<boolean> {
    let done = first;
    for (let tries = 0; !done && tries < 5; tries += 1) {
      t.s.restart();
      t.s.world.now += MINUTE;
      done = await t.s.person.leave();
    }
    return done;
  }

  it('waits for a held ready request and deletes its run before leaving', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }];
    const fetch = t.s.fetch;
    const happened: string[] = [];
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      t.s.fetch = async (input, init) => {
        if (init?.method !== 'PUT') return fetch(input, init);
        t.s.fetch = fetch;
        resolve();
        await new Promise<void>((go) => (release = go));
        return fetch(input, init);
      };
    });
    await t.post('Hello');
    await held;
    const deleteRuns = t.s.host.platform.deleteEndUserRuns.bind(t.s.host.platform);
    t.s.host.platform.deleteEndUserRuns = (id) => {
      happened.push('swept');
      return deleteRuns(id);
    };
    const leaving = t.s.person.leave().then((done) => {
      happened.push('answered');
      return done;
    });
    // Somebody whose request is not held begins to leave later and is gone before the release: whoever
    // did not wait for the held one would be as far by then.
    const other = talk();
    other.s.platform.state.script = () => [{ pause: true }];
    await other.say('Hello');
    expect(await gone(other, await other.s.person.leave())).toBe(true);
    happened.push('released');
    release();
    expect(await gone(t, await leaving)).toBe(true);
    expect(happened[0]).toBe('released');
    expect(happened).toContain('swept');
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.rows('drops')).toEqual([]);
  });

  it('retries failed cleanup after a restart before sweeping the platform', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }];
    await t.say('Hello');
    const cancel = t.s.host.platform.cancelRun.bind(t.s.host.platform);
    let calls = 0;
    t.s.host.platform.cancelRun = (id) =>
      (calls += 1) === 1
        ? Promise.reject(new PlatformApiError('network', 0, 'No cancellation receipt'))
        : cancel(id);
    const deleteRuns = t.s.host.platform.deleteEndUserRuns.bind(t.s.host.platform);
    let sweeps = 0;
    t.s.host.platform.deleteEndUserRuns = (id) => {
      sweeps += 1;
      return deleteRuns(id);
    };
    expect(await t.s.person.leave()).toBe(false);
    expect(sweeps).toBe(0);
    expect(t.rows('drops')).not.toEqual([]);
    expect(await gone(t, false)).toBe(true);
    expect(calls).toBeGreaterThan(1);
    expect(sweeps).toBeGreaterThan(0);
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.rows('drops')).toEqual([]);
  });

  it('ends what is under way, sends nothing new, and says when that is so', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }, { output: 'Too late.' }];
    await t.say('Hello');
    t.s.ports.turns.startOwn(look(t));
    await t.s.calm();
    await t.post('More');
    const closed = t.s.ports.turns.close();
    expect((await t.post('Even more')).status).toBe(503);
    expect(t.s.ports.turns.startOwn(look(t, 'occurrence-2'))).toBe(false);
    expect(await closed).toBe(false);
    t.s.world.now += MINUTE;
    expect(await t.s.ports.turns.close()).toBe(true);
    const calls = t.seen.calls.length;
    expect(t.s.platform.runs.size).toBe(0);
    await t.later(60 * MINUTE);
    t.s.restart();
    expect(await t.s.ports.turns.close()).toBe(true);
    t.s.person.wake();
    await t.later(60 * MINUTE);
    expect(t.seen.calls).toHaveLength(calls);
    expect(t.seen.ended).toEqual([]);
  });
});
