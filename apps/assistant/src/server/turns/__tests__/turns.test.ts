import { describe, expect, it } from 'vitest';

import { LIMITS } from '../../../shared/contract';
import { entry, prefer, recall, talk } from './talk';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('a message', () => {
  it('is kept, answered, paid for, and its run is taken off the platform', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ output: 'Good morning.', units: 420 }];
    expect((await t.say('Good morning')).status).toBe(200);
    const [said, answer] = await t.items();
    expect(said).toMatchObject({ who: 'person', cause: 'said', text: 'Good morning' });
    expect(answer).toMatchObject({ who: 'assistant', cause: 'answer', text: 'Good morning.' });
    expect(said?.turn).toBe(answer?.turn);
    expect(t.s.world.reserved).toMatchObject([{ lane: 'asked', units: 5_000, searches: 2 }]);
    expect(t.s.world.settled).toMatchObject([{ units: 420, searches: 0 }]);
    expect(JSON.parse(t.seen.bodies[0] ?? '')).toMatchObject({
      capability: 'agent.run@1',
      endUserId: 'end-user-1',
    });
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.rows('turns')).toMatchObject([{ state: 'done', request: null, refs: '{}' }]);
  });

  it('that comes twice is one message', async () => {
    const t = talk();
    await t.post('Hello', 'the-same-id');
    await t.post('Hello', 'the-same-id');
    await t.s.calm();
    await t.post('Hello', 'the-same-id');
    await t.s.calm();
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
    expect(t.s.core.today('messages')).toBe(1);
  });

  it('is checked, and is never older than a day nor from the future', async () => {
    const t = talk();
    const at = new Date(t.s.world.now).toISOString();
    for (const body of [
      { text: 'a', at },
      { id: 'first', text: 'a', at },
      { id: 'x'.repeat(65), text: 'a', at },
      { id: 'message-1', text: '  ', at },
      { id: 'message-1', text: 'x'.repeat(LIMITS.messageChars + 1), at },
      { id: 'message-1', text: 'a', at: 'yesterday' },
      { id: 'message-1', text: 'a' },
    ])
      expect((await t.s.request('POST /messages', { body })).status).toBe(400);
    for (const [id, when] of [
      ['message-1', '2026-12-01T00:00:00Z'],
      ['message-2', '2026-12-19T00:00:00Z'],
      ['message-3', '2027-01-01T00:00:00Z'],
    ])
      await t.s.request('POST /messages', { body: { id, text: 'a', at: when } });
    await t.s.calm();
    const said = (await t.items()).filter(({ who }) => who === 'person');
    expect(said.map(({ at: when }) => when)).toEqual([
      '2026-12-18T00:41:00.000Z',
      '2026-12-19T00:00:00.000Z',
      '2026-12-19T00:41:00.000Z',
    ]);
  });

  it('is refused when as many wait as may, or when the day is used up', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }];
    await t.say('First');
    for (let n = 0; n < LIMITS.waitingMessages; n += 1)
      expect((await t.post(`More ${n}`)).status).toBe(200);
    expect((await t.post('Too many')).body).toMatchObject({ error: { code: 'full' } });

    const messages = talk();
    messages.s.core.countToday('messages', LIMITS.messagesPerDay);
    expect((await messages.say('One more')).body).toMatchObject({
      error: { code: 'person_daily_limit' },
    });
    const units = talk();
    units.s.core.countToday('units', LIMITS.unitsPerDay);
    expect((await units.say('One more')).body).toMatchObject({
      error: { code: 'person_daily_limit' },
    });
    expect(await units.items()).toEqual([]);
    units.s.world.now += 24 * HOUR;
    expect((await units.say('A new day')).status).toBe(200);
  });
});

describe('what is left of the day', () => {
  it('stands beside the changes, and is nothing once the amounts are used up', async () => {
    const t = talk();
    const left = async () =>
      ((await t.changes()) as unknown as { messagesLeft: number }).messagesLeft;
    expect(await left()).toBe(LIMITS.messagesPerDay);
    await t.say('Hello');
    expect(await left()).toBe(LIMITS.messagesPerDay - 1);
    t.s.core.countToday('units', LIMITS.unitsPerDay);
    expect(await left()).toBe(0);
    t.s.world.now += 24 * HOUR;
    expect(await left()).toBe(LIMITS.messagesPerDay);
    t.s.core.countToday('messages', LIMITS.messagesPerDay + 5);
    expect(await left()).toBe(0);
  });
});

describe('messages while one is answered', () => {
  it('wait, and go into the next run together, after what was said before', async () => {
    const t = talk();
    t.s.platform.state.script = ({ input }) =>
      input === 'One' ? [{ pause: true }, { output: 'To one.' }] : [{ output: 'To the rest.' }];
    await t.say('One');
    await t.say('Two');
    await t.say('Three');
    expect(t.s.platform.runs.size).toBe(1);
    t.s.platform.resume(t.run().id);
    await t.later(MINUTE);
    expect(t.seen.composed.at(-1)).toMatchObject({
      words: 'Two\n\nThree',
      history: [expect.stringContaining('assistant: '), 'user: One', 'assistant: To one.'],
    });
    expect(await t.lines()).toEqual([
      'person: One',
      'person: Two',
      'person: Three',
      'assistant: To one.',
      'assistant: To the rest.',
    ]);
  });

  it('go in whole, the oldest first, while they fit', async () => {
    const t = talk();
    t.s.platform.state.script = ({ input }) =>
      input === 'One' ? [{ pause: true }, { output: 'To one.' }] : [{ output: 'More.' }];
    await t.say('One');
    const long = ['a', 'b', 'c'].map((letter) => letter.repeat(3_900));
    for (const text of [...long, 'short']) await t.say(text);
    t.s.platform.resume(t.run().id);
    await t.later(MINUTE);
    const inputs = [...new Set(t.seen.composed.map(({ words }) => words))];
    expect(inputs).toEqual(['One', `${long[0]}\n\n${long[1]}`, `${long[2]}\n\nshort`]);
  });

  it('never make more than one input holds, also when each has to say when it was written', async () => {
    const t = talk();
    t.s.world.dayUsed = true;
    for (const letter of ['a', 'b', 'c']) await t.say(letter.repeat(LIMITS.messageChars));
    await t.later(60 * MINUTE);
    t.s.world.dayUsed = false;
    await t.later(60 * MINUTE);
    expect(await t.lines()).toHaveLength(6);
    for (const { words } of t.seen.composed) expect(words.length).toBeLessThanOrEqual(8_000);
  });

  it('find one open turn in each lane, whoever asks the database', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }];
    await t.say('One');
    expect(() =>
      t.s.sql.run(
        "INSERT INTO turns (id, lane, state, run, give_up_at) VALUES ('x', 'asked', 'new', 'y', 0)",
      ),
    ).toThrow(/UNIQUE/u);
  });
});

describe('an answer', () => {
  it('holds what the run wrote in the end, names its memories, and shows what it made', async () => {
    const t = talk();
    t.s.platform.state.script = () => [
      { text: 'Let me look.', calls: [recall] },
      {
        text: 'Let me look.',
        calls: [entry('tax'), { name: 'remember', arguments: { title: 'tea' } }],
      },
      { output: 'You drink no coffee [m3]. I will tell you.', cut: true },
    ];
    await t.say('Tax tomorrow');
    const answer = (await t.items()).at(-1);
    expect(answer).toMatchObject({
      text: 'You drink no coffee. I will tell you.',
      used: [{ id: 'm3', text: 'about m3' }],
      noted: [{ id: 'memory-tea' }],
      cards: [{ kind: 'entry', entry: { id: 'entry-tax' } }],
      cut: true,
    });
    expect(answer).not.toHaveProperty('notOnAgenda');
    expect(t.seen.links).toEqual([
      [['m3'], answer?.turn, 'used'],
      [['memory-tea'], answer?.turn, 'noted'],
    ]);
  });

  it('that promises to speak up without an entry says so', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ output: 'I will tell you at nine.' }];
    await t.say('Tax tomorrow');
    expect((await t.items()).at(-1)).toMatchObject({ notOnAgenda: true });
  });

  it('is always handed to who reaches the person: a page that looks may just have been closed', async () => {
    const t = talk();
    await t.say('Hello');
    t.seen.looking = false;
    await t.say('Hello again');
    const answers = (await t.items()).filter(({ cause }) => cause === 'answer');
    expect(t.seen.announced).toEqual(answers.map(({ pos }) => [pos, 'own']));
  });

  it('without words says in the words of the app that it was done', async () => {
    const t = talk({ locale: 'en' });
    t.s.platform.state.script = () => [{ calls: [entry('tax')] }, { output: '' }];
    await t.say('Tax tomorrow');
    expect((await t.items()).at(-1)).toMatchObject({
      text: 'Done. Please check it below.',
      cards: [{ kind: 'entry' }],
    });
    t.s.platform.state.script = () => [{ calls: [prefer] }, { output: '' }];
    await t.say('Speak casually');
    expect((await t.items()).at(-1)).toMatchObject({ text: 'Done.' });
  });

  it('carries the addresses its run found, and the searches are counted', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }, { calls: [recall] }, { output: 'Two.' }];
    const { fetch } = t.s;
    t.s.fetch = async (input, init) => {
      const answer = await fetch(input, init);
      const text = await answer.text();
      return new Response(text.replace('"detail":{}', '"detail":{"webSearches":2}'), answer);
    };
    await t.say('Tea houses');
    const found = { title: 'Tea', url: 'https://tea.example' };
    t.run().steps.push({
      type: 'tool_call',
      id: 'w',
      name: 'web_search',
      arguments: { query: 'tea houses' },
    });
    await t.later(2_000);
    expect(t.turn()).toMatchObject({ state: 'working', doing: 'searching', query: 'tea houses' });
    t.run().steps.push({
      type: 'tool_result',
      id: 'w',
      name: 'web_search',
      output: '',
      sources: [found],
    });
    await t.later(2_000);
    expect(t.turn()).toEqual({ id: t.turn()?.id, state: 'working', doing: 'thinking' });
    t.s.platform.resume(t.run().id);
    await t.later(2_000);
    expect(t.seen.contexts).toMatchObject([{ web: true }]);
    expect((await t.items()).at(-1)).toMatchObject({ sources: [found] });
    expect(t.s.world.settled).toMatchObject([{ searches: 2 }]);
    expect(t.s.core.today('searches')).toBe(2);
    await t.say('And coffee');
    expect(t.seen.composed.at(-1)?.searches).toBe(2);
    expect(t.seen.composed.at(-2)?.searches).toBe(LIMITS.searchesPerDay - 2);
  });

  it('says what its tools are doing, and that it thinks once they have answered', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ calls: [recall, prefer] }, { pause: true }];
    await t.say('Call me Jiwoo');
    expect(t.turn()).toMatchObject({ state: 'working', doing: 'thinking' });
    const { steps } = t.run();
    steps.push({ type: 'tool_call', id: 'a', name: 'remember', arguments: {} });
    await t.later(2_000);
    expect(t.turn()).toMatchObject({ doing: 'noting' });
    steps.push({ type: 'tool_call', id: 'b', name: prefer.name, arguments: {} });
    await t.later(2_000);
    expect(t.turn()).toMatchObject({ doing: 'planning' });
    for (const [id, name] of [
      ['a', 'remember'],
      ['b', prefer.name],
    ] as const)
      steps.push({ type: 'tool_result', id, name, output: '' });
    await t.later(2_000);
    expect(t.turn()).toMatchObject({ doing: 'thinking' });
  });

  it('may lead only to what its run found or the person wrote, once it read from the web', async () => {
    const t = talk();
    await t.say('What is https://plain.example/?');
    expect(t.seen.known).toEqual([undefined]);
    t.s.platform.state.script = () => [{ pause: true }, { output: 'Two.' }];
    await t.say('Compare https://mine.example/a). with others');
    const sources = Array.from({ length: 10 }, (_, n) => ({
      title: `Page ${n}`,
      url: `https://found.example/${n}`,
    }));
    t.run().steps.push({ type: 'tool_result', id: 'w', name: 'web_search', output: '', sources });
    t.s.platform.resume(t.run().id);
    await t.later(2_000);
    const known = t.seen.known.at(-1) ?? [];
    for (const { url } of sources) expect(known).toContain(url);
    expect(known).toContain('https://mine.example/a');
    expect(known).not.toContain('https://plain.example/');
    expect((await t.items()).at(-1)?.sources).toHaveLength(8);
  });

  it('is composed with as many searches as the service still has', async () => {
    const t = talk();
    t.s.host.service.reserve = () => Promise.resolve({ searches: 1 });
    await t.say('Tea houses');
    expect(t.seen.composed.map(({ searches }) => searches)).toEqual([LIMITS.searchesPerDay, 1]);
  });
});

describe('a run that failed', () => {
  it('leaves the words and can be asked again, as a run of its own', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ fail: 'failed' }];
    await t.say('Hello');
    const failed = t.turn();
    expect(failed).toMatchObject({ state: 'failed', reason: 'unavailable' });
    expect((await t.items()).map(({ cause }) => cause)).toEqual(['said', 'notice']);

    t.s.platform.state.script = () => [{ output: 'Here I am.' }];
    expect((await t.s.request(`POST /turns/${failed?.id}/again`)).status).toBe(200);
    expect((await t.s.request(`POST /turns/${failed?.id}/again`)).status).toBe(200);
    await t.s.calm();
    expect(t.s.platform.state.putCalls).toBe(2);
    // What said that there was no answer is not true any more.
    expect(await t.lines()).toEqual(['person: Hello', 'gone: ', 'assistant: Here I am.']);
    expect(t.turn()).toBeUndefined();
    expect(t.s.core.today('messages')).toBe(1);
    expect((await t.s.request('POST /turns/no-such-turn/again')).status).toBe(404);
  });

  it('is not asked again once the conversation went on', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ fail: 'failed' }];
    await t.say('Hello');
    const failed = t.turn();
    t.s.platform.state.script = () => [{ output: 'Here.' }];
    await t.say('Are you there?');
    expect(t.seen.composed.at(-1)?.history).toContain('user: Hello');
    expect((await t.s.request(`POST /turns/${failed?.id}/again`)).status).toBe(409);
  });

  it('is told in the conversation, also to a person who just left and when the next words follow', async () => {
    const t = talk({ locale: 'en' });
    t.s.platform.state.script = ({ input }) =>
      input === 'One' ? [{ pause: true }, { fail: 'failed' }] : [{ output: 'To two.' }];
    await t.say('One');
    await t.say('Two');
    t.s.platform.resume(t.run().id);
    await t.later(MINUTE);
    const items = await t.items();
    expect(items.map(({ cause }) => cause)).toEqual(['said', 'said', 'notice', 'answer']);
    expect(t.seen.announced).toEqual(items.slice(2).map(({ pos }) => [pos, 'own']));
  });

  it('after it saved something is an answer with what was saved, and is not asked again', async () => {
    const t = talk({ locale: 'en' });
    t.s.platform.state.script = () => [{ calls: [entry('tax')] }, { fail: 'failed' }];
    await t.say('Tax tomorrow');
    const answer = (await t.items()).at(-1);
    expect(answer).toMatchObject({
      cause: 'answer',
      text: expect.stringContaining('is saved'),
      cards: [{ kind: 'entry', entry: { id: 'entry-tax' } }],
    });
    expect(t.turn()).toBeUndefined();
    expect((await t.s.request(`POST /turns/${answer?.turn}/again`)).status).toBe(409);
  });

  it('after it only changed how it speaks says so, and is not asked again', async () => {
    const t = talk({ locale: 'en' });
    t.s.platform.state.script = () => [{ calls: [recall, prefer] }, { fail: 'failed' }];
    await t.say('Speak casually');
    const answer = (await t.items()).at(-1);
    expect(answer).toMatchObject({ cause: 'answer', text: expect.stringContaining('is done') });
    expect(answer?.text).not.toContain('below');
    expect(t.turn()).toBeUndefined();

    const refused = talk();
    refused.s.platform.state.script = () => [
      { calls: [recall, { name: 'set_preference', arguments: {} }] },
      { fail: 'failed' },
    ];
    await refused.say('Speak casually');
    expect(refused.turn()).toMatchObject({ state: 'failed' });
  });

  it('because nobody answered it or ran it goes on as another run, unless it saved something', async () => {
    for (const code of ['expired', 'unavailable'] as const) {
      const t = talk();
      let runs = 0;
      t.s.platform.state.script = () =>
        (runs += 1) === 1 ? [{ calls: [recall] }, { fail: code }] : [{ output: 'Here.' }];
      await t.say('Hello');
      expect(t.turn()).toMatchObject({ state: 'waiting', reason: 'unavailable' });
      await t.later(MINUTE);
      expect(await t.lines()).toEqual(['person: Hello', 'assistant: Here.']);
      expect(new Set(t.s.world.settled.map(({ run }) => run)).size).toBe(2);
      expect(t.s.platform.runs.size).toBe(0);

      const saved = talk();
      saved.s.platform.state.script = () => [{ calls: [entry('tax')] }, { fail: code }];
      await saved.say('Tax');
      await saved.later(HOUR);
      expect(saved.effects()).toEqual(['tax']);
      expect(saved.s.platform.state.putCalls).toBe(1);
    }
  });

  it('for the amount of the day says so', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ fail: 'failed', reason: 'agent.run/unit-limit' }];
    await t.say('Hello');
    expect(t.turn()).toMatchObject({ state: 'failed', reason: 'service_daily_limit' });
  });

  it('or is gone from the platform does not leave the turn open', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }];
    await t.say('Hello');
    t.s.platform.runs.clear();
    await t.later(2_000);
    expect(t.turn()).toMatchObject({ state: 'failed' });
    expect(t.s.world.settled).toEqual([{ run: expect.any(String), units: 0, searches: 0 }]);
  });
});
