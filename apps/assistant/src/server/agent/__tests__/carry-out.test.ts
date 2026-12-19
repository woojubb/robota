import { describe, expect, it } from 'vitest';

import { agentStage } from './parts';

const calls = (...list: [string, Record<string, unknown>][]) =>
  list.map(([name, args], at) => ({ id: `c${at + 1}`, name, arguments: args }));

function ready(web = false) {
  const t = agentStage();
  const refs = t.agent.refs('{}');
  for (const id of ['one', 'two', 'three', 'four']) refs.ref('e', id);
  const carry = (...list: [string, Record<string, unknown>][]) =>
    t.agent.carryOut(calls(...list), { ...t.context, web, refs });
  return { ...t, carry };
}

describe('the arguments of a call', () => {
  it('are told what is missing or wrong, by name, and nothing is carried out', () => {
    const { carry, ran } = ready();
    const output = (args: Record<string, unknown>) => {
      const [result] = carry(['add_entry', args]);
      expect(result?.isError).toBe(true);
      return result?.output;
    };
    expect(output({ kind: 'party' })).toContain(
      '"kind" must be one of "remind", "todo"; "title" is missing',
    );
    expect(output({ kind: 'todo', title: 7 })).toContain('"title" must be a text');
    expect(output({ kind: 'todo', title: 'x', leadMinutes: 61 })).toContain(
      '"leadMinutes" must be at most 60',
    );
    expect(output({ kind: 'todo', title: 'x', leadMinutes: 1.5 })).toContain('a whole number');
    expect(output({ kind: 'todo', title: 'x', repeat: { days: [1, 9] } })).toContain(
      '"repeat.every" is missing; "repeat.days[1]" must be at most 7',
    );
    expect(ran).toEqual([]);
  });

  it('lose what the tool does not know, and null everywhere, which means left out', () => {
    const { carry, ran } = ready();
    const todo = { kind: 'todo', title: 'x' };
    carry(
      ['add_entry', { ...todo, leadMinutes: null, repeat: null, say: 'boo', constructor: 1 }],
      ['add_entry', { ...todo, repeat: { every: 'day', days: null } }],
    );
    expect(ran.map(({ args }) => args)).toEqual([todo, { ...todo, repeat: { every: 'day' } }]);
    expect(carry(['add_entry', { ...todo, title: null }])[0]?.output).toContain(
      '"title" is missing',
    );
  });

  it('say so when there is no such tool', () => {
    expect(ready().carry(['fly', {}])[0]).toMatchObject({ toolCallId: 'c1', isError: true });
  });
});

describe('a reply with several calls', () => {
  it('is carried out in order, and each result belongs to its call', () => {
    const { carry, ran } = ready();
    const results = carry(
      ['recall', { query: 'tea' }],
      ['add_entry', { kind: 'todo', title: 'x' }],
      ['remove_entries', { refs: ['e1', 'e2'] }],
    );
    expect(ran.map(({ name, call }) => [name, call])).toEqual([
      ['recall', 'c1'],
      ['add_entry', 'c2'],
      ['remove_entries', 'c3'],
    ]);
    expect(results.map(({ toolCallId, entries }) => [toolCallId, entries])).toEqual([
      ['c1', ['recall-1']],
      ['c2', ['add_entry-1']],
      ['c3', ['remove_entries-1']],
    ]);
  });

  it('puts three targets or more on one card, however many calls name them', () => {
    const { carry, ran, proposed } = ready();
    const results = carry(
      ['remove_entries', { refs: ['e1'] }],
      ['add_entry', { kind: 'todo', title: 'x' }],
      ['remove_entries', { refs: ['e2', 'e1'] }],
      ['remove_entries', { refs: ['e3'] }],
    );
    expect(proposed).toEqual([{ what: 'entries', does: 'remove', ids: ['one', 'two', 'three'] }]);
    expect(ran.map(({ name }) => name)).toEqual(['add_entry']);
    expect(results.flatMap(({ actions }) => actions)).toEqual(['card-1']);
    expect(results[3]?.output).toContain('Not done yet: 3 entries');
  });

  it('counts the same target once, and gives each kind of change its card', () => {
    const { carry, ran, proposed } = ready();
    carry(
      ['remove_entries', { refs: ['e1'] }],
      ['change_entries', { refs: ['e1', 'e2'], done: true }],
    );
    expect(ran).toHaveLength(2);
    carry(
      ['remove_entries', { refs: ['e1'] }],
      ['change_entries', { refs: ['e2', 'e3'], done: true }],
    );
    expect(proposed).toEqual([
      { what: 'entries', does: 'remove', ids: ['one'] },
      { what: 'entries', does: 'change', ids: ['two', 'three'], change: { done: true } },
    ]);
  });

  it('leaves a call that names nothing there is to its tool, also beside a card', () => {
    const { carry, ran, proposed } = ready();
    carry(
      ['remove_entries', { refs: ['e1', 'e2', 'e3'] }],
      ['change_entries', { refs: ['e9'], done: true }],
    );
    expect(proposed).toHaveLength(1);
    expect(ran.map(({ name }) => name)).toEqual(['change_entries']);
  });

  it('goes on after a tool that failed, which leaves nothing behind and only its name in the log', () => {
    const { s, carry, ran } = ready();
    const [broke, full, added] = s.core.change(() =>
      carry(['break_down', {}], ['say_full', {}], ['add_entry', { kind: 'todo', title: 'x' }]),
    );
    expect(broke).toMatchObject({ isError: true });
    expect(broke?.output).not.toContain('private');
    expect(full?.output).toContain('as many as there may be');
    expect(added?.isError).toBeUndefined();
    expect(ran).toHaveLength(1);
    expect(s.ports.profile.get().callMe).toBeUndefined();
    expect(s.world.logs).toEqual([
      { event: 'failed', detail: { what: 'tool break_down', kind: 'error' } },
      { event: 'failed', detail: { what: 'tool say_full', kind: 'full' } },
    ]);
  });
});

describe('a run with several replies', () => {
  /** Each reply finds the short names as the turn kept them after the one before. */
  function replies() {
    const t = agentStage();
    const first = t.agent.refs('{}');
    for (const id of ['one', 'two', 'three', 'four']) first.ref('e', id);
    let kept = first.keep();
    return {
      ...t,
      reply: (...list: [string, Record<string, unknown>][]) => {
        const refs = t.agent.refs(kept);
        const results = t.agent.carryOut(calls(...list), { ...t.context, refs });
        kept = refs.keep();
        return results;
      },
    };
  }

  it('asks from the third target on, and what was done before stays done', () => {
    const { reply, ran, proposed } = replies();
    reply(['remove_entries', { refs: ['e1'] }], ['remove_entries', { refs: ['e2'] }]);
    const [third] = reply(['remove_entries', { refs: ['e3'] }]);
    reply(['change_entries', { refs: ['e4'], done: true }]);
    expect(ran).toHaveLength(2);
    expect(proposed).toEqual([
      { what: 'entries', does: 'remove', ids: ['three'] },
      { what: 'entries', does: 'change', ids: ['four'], change: { done: true } },
    ]);
    expect(third?.output).toContain('What you did earlier in this run stays done');
  });

  it('counts one target once however often it is changed, and none of a call that failed', () => {
    const { reply, ran, proposed, s } = replies();
    reply(['change_entries', { refs: ['e1', 'e2'], done: true }]);
    reply(['change_entries', { refs: ['e1'], done: false }]);
    expect([ran.length, proposed.length]).toEqual([2, 0]);
    const t = replies();
    t.state.fail = true;
    t.reply(['remove_entries', { refs: ['e1', 'e2'] }]);
    t.state.fail = false;
    t.reply(['remove_entries', { refs: ['e3'] }]);
    expect(t.proposed).toEqual([]);
    expect(s.world.logs).toEqual([]);
  });
});

describe('what a tool is doing', () => {
  it('is told by the name of the tool, and nothing of one there is not', () => {
    const { agent } = agentStage();
    expect(agent.doing('recall')).toBe('recalling');
    expect(agent.doing('add_entry')).toBe('planning');
    expect(agent.doing('web_search')).toBeUndefined();
  });
});

describe('a run that has read from the web', () => {
  it('may add, but changes nothing that was there before', () => {
    const { carry, ran } = ready(true);
    const [removed, added] = carry(
      ['remove_entries', { refs: ['e1'] }],
      ['add_entry', { kind: 'todo', title: 'x' }],
    );
    expect(removed?.isError).toBe(true);
    expect(removed?.output).toContain('Say what you would change and let them answer.');
    expect(added?.isError).toBeUndefined();
    expect(ran.map(({ name }) => name)).toEqual(['add_entry']);
  });
});
