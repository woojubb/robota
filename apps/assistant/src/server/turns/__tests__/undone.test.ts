/** The model says that it did something, and called no tool for it: the person never reads that as it stands. */
import { describe, expect, it } from 'vitest';

import { LIMITS } from '../../../shared/contract';
import { entry, recall, talk } from './talk';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CLAIM = 'It is saved for tomorrow.';
const PROMISE = 'I will tell you tomorrow at nine [m3].';

type TTalk = ReturnType<typeof talk>;
type TPlan = ReturnType<TTalk['s']['platform']['state']['script']>;

/** Each run of the turn does what its plan says; one more than that is a mistake. */
function runs(t: TTalk, ...plans: TPlan[]): void {
  t.s.platform.state.script = () => {
    const plan = plans.shift();
    if (!plan) throw new Error('one run too many');
    // The platform takes the stages out of a plan as it goes.
    return [...plan];
  };
}
const done: TPlan = [{ calls: [entry('tax')] }, { output: 'Now it is on your agenda.', units: 30 }];

describe('an answer that says it did what it did not do', () => {
  it('is not shown: the same words go once more, told what was said and not done', async () => {
    const t = talk();
    runs(
      t,
      [{ output: CLAIM, units: 20 }],
      [{ pause: true }, { calls: [entry('tax')] }, { output: 'Now it is on your agenda.' }],
    );
    await t.say('Tax tomorrow');
    expect(t.turn()).toEqual({ id: t.turn()?.id, state: 'working', doing: 'thinking' });
    expect(await t.lines()).toEqual(['person: Tax tomorrow']);
    expect(t.seen.composed.map(({ words, undone }) => [words, undone])).toEqual([
      ['Tax tomorrow', undefined],
      ['Tax tomorrow', undefined],
      ['Tax tomorrow', CLAIM],
      ['Tax tomorrow', CLAIM],
    ]);
    // The first run is paid for and gone while the second one works.
    expect(t.s.world.settled).toMatchObject([{ units: 20 }]);
    expect(t.s.platform.runs.size).toBe(1);

    t.s.platform.resume(t.run().id);
    await t.later(MINUTE);
    expect(await t.lines()).toEqual([
      'person: Tax tomorrow',
      'assistant: Now it is on your agenda.',
    ]);
    expect((await t.items()).at(-1)).toMatchObject({ cards: [{ kind: 'entry' }] });
    expect(t.effects()).toEqual(['tax']);
    const { reserved, settled } = t.s.world;
    expect(new Set(reserved.map(({ run }) => run)).size).toBe(2);
    expect(settled.map(({ run }) => run)).toEqual(reserved.map(({ run }) => run));
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.s.core.today('messages')).toBe(1);
    expect(t.rows('turns')).toMatchObject([{ state: 'done', undone: null }]);
  });

  it('is one also after a look or a tool that refused, and not after one that did something', async () => {
    const refused = { name: 'add_entry', arguments: {} };
    const t = talk();
    runs(t, [{ calls: [recall, refused] }, { output: CLAIM }], done);
    await t.say('Tax tomorrow');
    expect(await t.lines()).toContain('assistant: Now it is on your agenda.');

    for (const plan of [
      [{ calls: [entry('tax')] }, { output: CLAIM }],
      [{ output: 'Good morning.' }],
    ] as TPlan[]) {
      const once = talk();
      runs(once, plan);
      await once.say('Hello');
      expect(await once.lines()).toHaveLength(2);
      expect(once.s.platform.state.putCalls).toBe(1);
    }
  });

  it('is heard with whether a change was refused, and stays marked when nothing comes of the second run', async () => {
    const VAGUE = 'It is gone.';
    const refused = { calls: [{ name: 'remove_entries', arguments: {} }] };
    const looked = { calls: [{ name: 'recall', arguments: {} }] };
    const WAYS: [TPlan[], object][] = [
      [[[refused, { output: VAGUE }], [{ output: 'It is still there.' }]], {}],
      [[[refused, { output: VAGUE }], [{ fail: 'failed' }]], { text: VAGUE, unchanged: true }],
      [[[refused, { calls: [entry('tax')] }, { output: VAGUE }]], { text: VAGUE }],
      [[[looked, { output: VAGUE }]], { text: VAGUE }],
    ];
    for (const [plans, shown] of WAYS) {
      const t = talk();
      runs(t, ...plans);
      await t.say('Remove the tax');
      const answer = (await t.items()).at(-1);
      expect(answer).toMatchObject({ cause: 'answer', ...shown });
      expect(answer && 'unchanged' in answer).toBe('unchanged' in shown);
      expect(t.s.platform.state.putCalls).toBe(plans.length);
    }
  });

  it('gets one more run and no third, also when a platform was away or a run was left alone', async () => {
    const t = talk();
    runs(t, [{ output: CLAIM }], [{ output: PROMISE }]);
    await t.say('Tax tomorrow');
    expect((await t.items()).at(-1)).toMatchObject({
      text: 'I will tell you tomorrow at nine.',
      notOnAgenda: true,
    });
    expect((await t.items()).at(-1)).not.toHaveProperty('unchanged');

    const alone = talk();
    runs(alone, [{ output: CLAIM }], [{ fail: 'expired' }], [{ output: 'It is saved now.' }]);
    await alone.say('Tax tomorrow');
    await alone.later(MINUTE);
    expect(await alone.lines()).toEqual(['person: Tax tomorrow', 'assistant: It is saved now.']);
    expect((await alone.items()).at(-1)).toMatchObject({ unchanged: true });
    expect(alone.seen.composed.at(-1)?.undone).toBe(CLAIM);

    const busy = talk();
    runs(busy, [{ output: CLAIM }], done);
    const { fetch } = busy.s;
    let submitted = 0;
    busy.s.fetch = (input, init) => {
      if (init?.method === 'PUT' && (submitted += 1) === 2) busy.s.platform.state.refuseQuota = 5;
      return fetch(input, init);
    };
    await busy.say('Tax tomorrow');
    expect(busy.turn()).toMatchObject({ state: 'waiting', reason: 'unavailable' });
    expect(await busy.lines()).toHaveLength(1);
    await busy.later(5 * MINUTE);
    expect(await busy.lines()).toContain('assistant: Now it is on your agenda.');
  });

  it('gets no second run when it read from the web, and is shown at once with a mark', async () => {
    const t = talk();
    runs(t, [{ pause: true }, { output: CLAIM }]);
    await t.say('What became of my flight?');
    const found = { title: 'News', url: 'https://news.example/flight' };
    t.run().steps.push({
      type: 'tool_result',
      id: 'w',
      name: 'web_search',
      output: '',
      sources: [found],
    });
    t.s.platform.resume(t.run().id);
    await t.later(MINUTE);
    expect((await t.items()).slice(1)).toMatchObject([
      { text: CLAIM, unchanged: true, sources: [found] },
    ]);
    expect(t.s.platform.state.putCalls).toBe(1);
    expect(t.turn()).toBeUndefined();
  });

  it('leaves words that came meanwhile to the next turn, whatever becomes of the second run', async () => {
    const WAYS: [TPlan, string[]][] = [
      [[{ fail: 'failed' }], [CLAIM]],
      [done, ['Now it is on your agenda.']],
    ];
    for (const [second, shown] of WAYS) {
      const t = talk();
      runs(t, [{ pause: true }, { output: CLAIM }], second, [{ output: 'It is Lima.' }]);
      await t.say('Tax tomorrow');
      await t.say('And the capital of Peru?');
      t.s.platform.resume(t.run().id);
      await t.later(MINUTE);
      expect(await t.lines()).toEqual([
        'person: Tax tomorrow',
        'person: And the capital of Peru?',
        ...shown.map((text) => `assistant: ${text}`),
        'assistant: It is Lima.',
      ]);
      expect([...new Set(t.seen.composed.map(({ words }) => words))]).toEqual([
        'Tax tomorrow',
        'And the capital of Peru?',
      ]);
      const [first, second_, ...answers] = (await t.items()).map(({ turn }) => turn);
      expect(answers).toEqual([first, second_]);
    }
  });

  it('waits only minutes for its second run, since there is an answer already', async () => {
    const away = talk();
    runs(away, [{ output: CLAIM }]);
    const { fetch } = away.s;
    let submitted = 0;
    away.s.fetch = (input, init) => {
      if (init?.method === 'PUT' && (submitted += 1) === 2) away.s.platform.state.down = true;
      return fetch(input, init);
    };
    await away.say('Tax tomorrow');
    expect(away.turn()).toMatchObject({ state: 'waiting', reason: 'unavailable' });
    await away.later(5 * MINUTE);
    expect(away.turn()).toBeUndefined();
    expect((await away.items()).slice(1)).toMatchObject([{ text: CLAIM, unchanged: true }]);

    const slow = talk();
    runs(slow, [{ output: CLAIM }], [{ pause: true }]);
    await slow.say('Tax tomorrow');
    await slow.later(6 * MINUTE);
    expect((await slow.items()).slice(1)).toMatchObject([{ text: CLAIM, unchanged: true }]);
    expect(slow.s.platform.runs.size).toBe(0);
  });

  it('is nothing to the lane of the assistant itself, which can only read', async () => {
    const t = talk();
    runs(t, [{ output: PROMISE }]);
    const tellAt = t.s.world.now + HOUR;
    t.s.ports.turns.startOwn({ occurrence: 'o1', kind: 'look', title: 'Weather', tellAt });
    await t.s.calm();
    expect(t.seen.ended).toMatchObject([['o1', { text: 'I will tell you tomorrow at nine.' }]]);
  });

  it('is not repeated to a run once a memory changed, since it could hold what was deleted', async () => {
    const t = talk();
    runs(t, [{ output: CLAIM }], done);
    const { reserve } = t.s.host.service;
    let asked = 0;
    t.s.host.service.reserve = (input) => {
      if ((asked += 1) === 2) t.s.core.change((change) => change.touch('memory'));
      return reserve(input);
    };
    await t.say('Tax tomorrow');
    expect(t.seen.composed.map(({ undone }) => undone)).toEqual([
      undefined,
      undefined,
      CLAIM,
      undefined,
    ]);
    expect(t.seen.bodies.join()).not.toContain(CLAIM);
    expect(await t.lines()).toContain('assistant: Now it is on your agenda.');
  });

  it('that is stopped before the second one ends is over, and nothing of it is said', async () => {
    const t = talk();
    runs(t, [{ output: CLAIM }], [{ pause: true }]);
    await t.say('Tax tomorrow');
    expect((await t.s.request(`POST /turns/${t.turn()?.id}/stop`)).status).toBe(200);
    await t.s.calm();
    await t.later(MINUTE);
    expect(await t.lines()).toEqual(['person: Tax tomorrow']);
    expect(t.turn()).toBeUndefined();
    expect(t.s.platform.runs.size).toBe(0);
    expect(new Set(t.s.world.settled.map(({ run }) => run)).size).toBe(2);
    expect(JSON.stringify(t.rows('turns'))).not.toContain(CLAIM);
  });
});

describe('a second run that brings no answer', () => {
  /** Ways in which there is no room for it, or nothing comes of it. */
  const WAYS: [name: string, set: (t: TTalk, first: string) => void][] = [
    [
      "the person's amount is used up",
      (t, output) => runs(t, [{ output, units: LIMITS.unitsPerDay }]),
    ],
    [
      "the service's day is used up",
      (t, output) => {
        runs(t, [{ output }]);
        const { reserve } = t.s.host.service;
        let asked = 0;
        t.s.host.service.reserve = (input) =>
          (asked += 1) === 1 ? reserve(input) : Promise.resolve('day_used');
      },
    ],
    [
      "the platform's day is used up",
      (t, output) => {
        runs(t, [{ output }]);
        t.s.platform.state.quota = { reason: 'project-units', resetsAt: '2026-12-20T00:00:00Z' };
        const { fetch } = t.s;
        let submitted = 0;
        t.s.fetch = (input, init) => {
          if (init?.method === 'PUT' && (submitted += 1) === 2)
            t.s.platform.state.refuseQuota = Infinity;
          return fetch(input, init);
        };
      },
    ],
    ['it fails', (t, output) => runs(t, [{ output }], [{ fail: 'failed' }])],
    ['it has nothing to say', (t, output) => runs(t, [{ output }], [{ output: '' }])],
  ];

  it.each(WAYS)('when %s: a promise is shown as one nobody keeps yet', async (_name, set) => {
    const t = talk();
    set(t, PROMISE);
    await t.say('Tax tomorrow');
    expect((await t.items()).slice(1)).toMatchObject([
      {
        cause: 'answer',
        text: 'I will tell you tomorrow at nine.',
        notOnAgenda: true,
        used: [{ id: 'm3' }],
      },
    ]);
    expect(t.turn()).toBeUndefined();
    await t.later(MINUTE);
    expect(t.rows('drops')).toEqual([]);
  });

  it.each(WAYS)(
    'when %s: what was said is shown, marked as having changed nothing',
    async (_name, set) => {
      const t = talk();
      set(t, CLAIM);
      await t.say('Is the tax on my agenda?');
      const shown = (await t.items()).slice(1);
      // It may have been true and only sounded like that, so it is never lost.
      expect(shown).toMatchObject([{ cause: 'answer', text: CLAIM, unchanged: true }]);
      expect(shown[0]).not.toHaveProperty('notOnAgenda');
      expect(t.turn()).toBeUndefined();
      await t.later(MINUTE);
      expect(t.rows('drops')).toEqual([]);
    },
  );

  it('but an answer that says nothing of the kind is shown as it is', async () => {
    const t = talk();
    runs(t, [{ output: CLAIM }], [{ output: 'It stands there since Monday.' }]);
    await t.say('Is the tax on my agenda?');
    const shown = (await t.items()).at(-1);
    expect(shown).toMatchObject({ text: 'It stands there since Monday.' });
    expect(shown).not.toHaveProperty('unchanged');
  });

  it('but did something first says what was saved', async () => {
    const t = talk({ locale: 'en' });
    runs(t, [{ output: PROMISE }], [{ calls: [entry('tax')] }, { fail: 'failed' }]);
    await t.say('Tax tomorrow');
    const answer = (await t.items()).at(-1);
    expect(answer).toMatchObject({ cause: 'answer', cards: [{ kind: 'entry' }] });
    expect(answer?.text).not.toContain('tell you');
    expect(answer).not.toHaveProperty('notOnAgenda');
    expect(answer).not.toHaveProperty('unchanged');
  });
});

describe('an object lost between the two runs', () => {
  const plans = (t: TTalk) => runs(t, [{ output: CLAIM, units: 20 }], done);

  it('makes the second run once, wherever it was lost', async () => {
    const calm = talk();
    plans(calm);
    await calm.say('Tax tomorrow');
    const { calls } = calm.seen;
    expect(calls.filter((call) => call.startsWith('PUT'))).toHaveLength(2);
    for (const [index, call] of calls.entries())
      for (const arrived of [false, true]) {
        const where = `${index} ${call}, ${arrived ? 'arrived' : 'not arrived'}`;
        const t = talk();
        plans(t);
        await t.sayAndLose('Tax tomorrow', (_call, at) => at === index, arrived);
        await t.later(10 * MINUTE);
        expect(await t.lines(), where).toEqual([
          'person: Tax tomorrow',
          'assistant: Now it is on your agenda.',
        ]);
        expect(t.effects(), where).toEqual(['tax']);
        expect(new Set(t.s.world.settled.map(({ run }) => run)).size, where).toBe(2);
        expect(t.s.core.today('units'), where).toBe(50);
        expect(t.s.platform.runs.size, where).toBe(0);
        expect(t.rows('drops'), where).toEqual([]);
      }
  });
});
