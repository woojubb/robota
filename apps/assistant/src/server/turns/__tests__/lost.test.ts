/** The object is lost in the middle of an answer, at every call it makes, and goes on from what it kept. */
import { describe, expect, it } from 'vitest';
import { PlatformApiError } from '@robota-sdk/agent-platform/client';
import { outputsOf } from '@robota-sdk/agent-platform-robota/testing';

import { entry, recall, talk } from './talk';

const MINUTE = 60_000;

/** Every call of an answer that uses its tools twice, in the order in which they are made. */
const POINTS: [call: string, at: RegExp][] = [
  ['the reservation', /^reserve/u],
  ['submitting', /^PUT/u],
  ['answering the tool', /^POST .*answer$/u],
  ['reporting what it used', /^settle/u],
  ['deleting the run', /^DELETE/u],
];

describe.each(POINTS)('an object lost at %s', (_name, at) => {
  it.each([
    ['before it arrived', false],
    ['after it arrived', true],
  ])('%s answers once, with each tool carried out once', async (_when, arrived) => {
    const t = talk();
    t.s.platform.state.script = () => [
      { calls: [entry('tax'), recall], text: 'One moment.' },
      { calls: [entry('yoga')] },
      { output: 'Both are on your agenda.', units: 700 },
    ];
    await t.sayAndLose('Remind me of two things', at, arrived);
    await t.later(5 * MINUTE);

    expect(await t.lines()).toEqual([
      'person: Remind me of two things',
      'assistant: Both are on your agenda.',
    ]);
    expect(t.effects()).toEqual(['tax', 'yoga']);
    expect(new Set(t.s.world.settled.map(({ run }) => run)).size).toBe(1);
    expect(t.s.world.settled[0]).toMatchObject({ units: 700 });
    expect(t.s.core.today('units')).toBe(700);
    expect(new Set(t.seen.bodies).size).toBe(1);
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.rows('drops')).toEqual([]);
    expect(t.rows('calls')).toEqual([]);
    expect(t.turn()).toBeUndefined();
    expect(t.s.world.alarm).toBeNull();
  });
});

describe('an object lost while the answer is written', () => {
  it('releases its reservation without cancelling another request under the same id', async () => {
    const t = talk();
    const { platform } = t.s.host;
    const put = platform.putRun.bind(platform);
    let taken = '';
    platform.putRun = (id, body) => {
      if (taken) return put(id, body);
      taken = id;
      return put(id, {
        ...body,
        request: { ...(body.request as Record<string, unknown>), input: 'Another request' },
      }).then(() => Promise.reject(new PlatformApiError('run_conflict', 409, 'Another request')));
    };
    await t.say('Hello');
    expect(t.s.platform.runs.has(taken)).toBe(true);
    expect(t.s.world.settled).toContainEqual({ run: taken, units: 0, searches: 0 });
    await t.later(MINUTE);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
  });

  it('finds the answer when its alarm rings, and at once when somebody writes', async () => {
    for (const wake of ['alarm', 'message']) {
      const t = talk();
      t.s.platform.state.script = () => [{ pause: true }, { output: 'Here.' }];
      await t.sayAndLose('Hello', /^GET/u, true);
      t.s.platform.resume(t.run().id);
      if (wake === 'alarm') await t.later(MINUTE);
      else await t.say('Still there?');
      expect((await t.lines()).slice(0, 1)).toEqual(['person: Hello']);
      expect(await t.lines()).toContain('assistant: Here.');
      expect(t.s.platform.state.putCalls).toBe(wake === 'alarm' ? 1 : 2);
    }
  });

  it('sends the same request again under the same id', async () => {
    const t = talk();
    await t.sayAndLose('Hello', /^PUT/u, false);
    expect(t.s.platform.runs.size).toBe(0);
    t.s.world.now += 1_000;
    t.s.ports.turns.kick();
    await t.s.calm();
    expect(t.seen.bodies).toHaveLength(2);
    expect(t.seen.bodies[1]).toBe(t.seen.bodies[0]);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
  });

  it('gives the kept results again when the tools were carried out and the answer did not leave', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ calls: [entry('tax')] }, { output: 'Saved.' }];
    await t.sayAndLose('Tax tomorrow', /^POST .*answer$/u, false);
    expect(t.effects()).toEqual(['tax']);
    const run = t.run();
    await t.later(MINUTE);
    expect(t.effects()).toEqual(['tax']);
    expect(run.answered).toHaveLength(1);
    expect(outputsOf(run)[0]?.output).toBe('Saved tax');
  });
});

describe('a tool', () => {
  it('keeps an empty action as answered after the reply is lost', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ calls: [] }, { output: 'Nothing to do.' }];
    await t.sayAndLose('Hello', /^POST .*answer$/u, false);
    await t.later(MINUTE);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Nothing to do.']);
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.rows('calls')).toEqual([]);
  });

  it('that fails in the middle leaves neither its effect nor a note, and is tried again', async () => {
    let failing = true;
    const t = talk();
    const { carryOut } = t.s.ports.agent;
    t.s.ports.agent.carryOut = (calls, context) => {
      const done = carryOut(calls, context);
      if (failing) throw new TypeError('broken');
      return done;
    };
    t.s.platform.state.script = () => [{ calls: [entry('tax')] }, { output: 'Saved.' }];
    await t.say('Tax tomorrow');
    expect(t.effects()).toEqual([]);
    expect(t.rows('calls')).toEqual([]);
    expect(t.turn()).toMatchObject({ state: 'waiting' });
    failing = false;
    await t.later(MINUTE);
    expect(t.effects()).toEqual(['tax']);
    expect(await t.lines()).toContain('assistant: Saved.');
  });

  it('is carried out again when a later reply gives its call a name that was used before', async () => {
    const t = talk();
    t.s.platform.state.script = () => [
      { calls: [entry('tax')] },
      { calls: [entry('yoga')] },
      { output: 'Saved.' },
    ];
    const { fetch } = t.s;
    t.s.fetch = async (input, init) => {
      const asked = [...t.s.platform.runs.values()].at(-1)?.action?.request.toolCalls[0]?.id;
      const body = init?.body ? String(init.body).replace('"call_0"', `"${asked}"`) : undefined;
      const answer = await fetch(input, { ...init, ...(body ? { body } : {}) });
      return new Response((await answer.text()).replace(/"call_\d+_0"/gu, '"call_0"'), answer);
    };
    await t.say('Two things');
    expect(t.effects()).toEqual(['tax', 'yoga']);
  });
});
