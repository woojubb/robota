/** The assistant's own lane, and leaving. */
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
    await closed;
    await t.s.ports.turns.close();
    const calls = t.seen.calls.length;
    expect([...t.s.platform.runs.values()].map(({ status }) => status)).toEqual([
      'cancelled',
      'cancelled',
    ]);
    await t.later(60 * MINUTE);
    t.s.restart();
    t.s.person.wake();
    await t.later(60 * MINUTE);
    expect(t.seen.calls).toHaveLength(calls);
    expect(t.seen.ended).toEqual([]);
  });
});
