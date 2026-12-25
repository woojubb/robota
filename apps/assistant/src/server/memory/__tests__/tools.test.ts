import { describe, expect, it } from 'vitest';

import { LIMITS } from '../../../shared/contract';
import { counted } from '../../__tests__/counted';
import korean from './__fixtures__/korean.json';
import { entry, remembering } from './stand-ins';

function knowing(entries = [entry('entry-1', korean.entry)]) {
  const s = remembering({ entries });
  for (const { about, text, name } of korean.memories)
    s.tool('remember').run({ about, text, ...(name ? { name } : {}), asked: true }, s.call());
  return s;
}

describe('the tools of memory', () => {
  it('begin with the one that takes a query, and delete nothing after reading the web', () => {
    const s = remembering();
    const tools = s.person.features.find(({ name }) => name === 'memory')?.tools ?? [];
    expect(tools.map(({ name, ownWishOnly }) => [name, ownWishOnly])).toEqual([
      ['recall', undefined],
      ['remember', undefined],
      ['forget', true],
    ]);
    expect(tools[0]?.parameters).toMatchObject({ required: ['query'] });
  });
});

describe('remember', () => {
  it('keeps what it knows word for word as it is, and deleting it still reaches who said it again', async () => {
    const s = remembering();
    const told = { about: 'me', text: 'drinks coffee again' };
    const [id = ''] = s.tool('remember').run(told, s.call({ turn: 'first' })).memories ?? [];
    s.talk.say('person', 'Thanks for the coffee', 'second');
    const call = s.call({ turn: 'second' });
    const again = s.tool('remember').run({ ...told, replaces: call.refs.ref('m', id) }, call);
    expect(again.output).toContain('already');
    expect(again).not.toHaveProperty('memories');
    expect(again).not.toHaveProperty('isError');
    expect(s.ports.memory.views().map((view) => view.id)).toEqual([id]);
    await s.request(`DELETE /memories/${id}`, { query: { words: '1' } });
    expect(s.talk.read()).toEqual([]);
  });

  it('keeps the same words anew when they are about somebody else', () => {
    const s = remembering();
    const told = { about: 'person', name: 'Minsu', text: 'Minsu and Jisu are siblings' };
    const [id = ''] = s.tool('remember').run(told, s.call({ turn: 'first' })).memories ?? [];
    const call = s.call({ turn: 'second' });
    const replaces = call.refs.ref('m', id);
    expect(s.tool('remember').run({ ...told, name: 'Jisu', replaces }, call).memories).toHaveLength(
      1,
    );
    expect(s.ports.memory.views()).toMatchObject([{ name: 'Jisu' }]);
  });
});

describe('recall', () => {
  it.each(korean.questions)('finds for "%s": %s', (query, sentence) => {
    const s = knowing();
    const { output } = s.tool('recall').run({ query }, s.call());
    const [, first] = output.split('\n');
    expect(first).toBe(`m1: ${JSON.stringify(sentence)}`);
  });

  it('looks in memories, the agenda and what was said, and gives each a name to call it by', () => {
    const s = knowing();
    s.talk.say('person', korean.rare, 'turn-0', Date.parse('2026-11-02T01:30:00Z'));
    const call = s.call();
    const { output } = s.tool('recall').run({ query: korean.rareQuery }, call);
    expect(output).toContain(`e1: ${JSON.stringify(korean.entry)}, 2026-12-21 15:00`);
    expect(output).toContain(`2026-11-02 10:30 They: ${JSON.stringify(korean.rare)}`);
    const [, ref = ''] = /^(m\d+): /mu.exec(output) ?? [];
    expect(s.ports.memory.named([call.refs.id('m', ref) ?? ''])).toHaveLength(1);
    expect(call.refs.id('e', 'e1')).toBe('entry-1');
  });

  it('counts as using what it clearly found, for an answer that does not name it', async () => {
    const s = knowing();
    const [[query, sentence] = []] = korean.questions;
    s.talk.say('person', query ?? '', 'asking');
    s.tool('recall').run({ query }, s.call({ turn: 'asking' }));
    const used = s.ports.memory.views().filter((view) => view.words);
    expect(s.ports.memory.named(used.map(({ id }) => id)).map(({ text }) => text)).toContain(
      sentence,
    );
    expect(used.length).toBeLessThan(4);
    await s.request(`DELETE /memories/${used[0]?.id}`);
    expect(s.talk.read()).toEqual([]);
  });

  it.each(korean.mixed)('finds "%s" for a word with a particle: %s', (text, query) => {
    const s = knowing();
    s.tool('remember').run({ text, about: 'other' }, s.call());
    const [, first] = s.tool('recall').run({ query }, s.call()).output.split('\n');
    expect(first).toContain(text);
  });

  it.each(korean.said)(
    'finds what was said, however the word is written: "%s" for "%s"',
    (text, query) => {
      const s = remembering();
      s.talk.say('person', text, 'turn-0');
      for (let n = 0; n < 50; n += 1) s.talk.say('person', `${korean.common} ${n}`, `turn-${n}`);
      expect(s.tool('recall').run({ query }, s.call()).output).toContain(JSON.stringify(text));
    },
  );

  it('finds an old message with a rare word under many with a common one', () => {
    const s = knowing();
    s.talk.say('person', korean.rare, 'old');
    for (let n = 0; n < 2_000; n += 1) s.talk.say('person', `${korean.common} ${n}`, `turn-${n}`);
    expect(s.tool('recall').run({ query: korean.rareQuery }, s.call()).output).toContain(
      korean.rare,
    );
  });

  it('asks the same of the database however many memories and messages there are', () => {
    /** What a recall and the choice for a run ask of the database. */
    const work = (memories: number, messages: number) => {
      const s = remembering();
      for (let n = 0; n < memories; n += 1)
        s.tool('remember').run({ about: 'other', text: `Tea ${n}` }, s.call());
      // In another life the object knows nothing yet, and has the conversation of the database.
      s.restart();
      const say = (text: string, turn: string) =>
        s.ports.thread.add({ who: 'person', cause: 'said', text, turn });
      say(korean.rare, 'old');
      for (let n = 1; n < messages; n += 1) say(`${korean.common} ${n}`, `turn-${n}`);
      const asked = counted(s.sql);
      const query = `${korean.rareQuery} ${korean.common}`;
      expect(s.tool('recall').run({ query }, s.call()).output).toContain(korean.rare);
      expect(s.ports.memory.forRun(query, 4_500)).not.toEqual([]);
      return asked();
    };
    const few = work(10, 100);
    expect(work(10, 1_000)).toEqual(few);
    expect(work(LIMITS.memories, 100)).toEqual(few);
  });

  it('gives at most 4,000 characters, and the part of a long message that matters', () => {
    const s = remembering();
    for (let n = 0; n < 100; n += 1) {
      s.tool('remember').run({ about: 'other', text: `Tea ${n} ${'x'.repeat(200)}` }, s.call());
      s.talk.say('person', `${'y '.repeat(900)}green tea ${n} ${'z '.repeat(900)}`, `turn-${n}`);
    }
    const { output } = s.tool('recall').run({ query: 'tea' }, s.call());
    expect(output.length).toBeLessThanOrEqual(4_000);
    expect(output.match(/green tea/gu)?.length).toBeGreaterThan(3);
  });

  it('says that nothing was found', () => {
    const s = knowing([]);
    expect(s.tool('recall').run({ query: 'astronomy' }, s.call()).output).toContain('Nothing');
    expect(s.tool('recall').run({ query: ' ' }, s.call()).isError).toBe(true);
    expect(s.tool('recall').run({}, s.call()).isError).toBe(true);
  });
});

describe('remember', () => {
  it('keeps nothing in a run that has read from the web', () => {
    const s = remembering();
    const args = { text: 'Likes tea', about: 'me', asked: true };
    expect(s.tool('remember').run(args, s.call({ web: true }))).toMatchObject({ isError: true });
    expect(s.texts()).toEqual([]);
  });

  it('keeps a fact with the turn it was said in, and says what was kept', () => {
    const s = remembering();
    const call = s.call();
    s.talk.say('person', 'Mina is a friend', call.turn);
    const outcome = s
      .tool('remember')
      .run({ text: 'a friend', about: 'person', name: 'Mina' }, call);
    const [memory] = s.ports.memory.views();
    expect(outcome).toEqual({ output: 'Kept as m1: "Mina, a friend".', memories: [memory?.id] });
    expect(memory).toMatchObject({ from: 'talk', words: true, name: 'Mina' });
  });

  it('keeps a fact once, however often it is told', () => {
    const s = remembering();
    const first = s.tool('remember').run({ text: 'Likes tea', about: 'me' }, s.call());
    expect(s.tool('remember').run({ text: 'Likes tea', about: 'me' }, s.call()).memories).toEqual(
      first.memories,
    );
    expect(s.texts()).toEqual(['Likes tea']);
  });

  it('takes null for a correction as none', () => {
    const s = remembering();
    const told = { text: 'Likes tea', about: 'me', name: null, replaces: null, asked: null };
    expect(s.tool('remember').run(told, s.call()).isError).toBeUndefined();
    expect(s.texts()).toEqual(['Likes tea']);
  });

  it('replaces what it corrects, also under another name, with all the turns of the old one', async () => {
    const s = remembering();
    s.talk.say('person', 'A friend plays chess', 'turn-1');
    s.tool('remember').run({ text: 'A friend plays chess', about: 'other' }, s.call());
    const call = s.call({ turn: 'turn-2' });
    s.talk.say('person', 'That is Mina', 'turn-2');
    const ref = call.refs.ref('m', s.ports.memory.views()[0]?.id ?? '');
    const args = { text: 'plays chess', about: 'person', name: 'Mina', replaces: ref };
    s.tool('remember').run(args, call);
    const [memory, ...others] = s.ports.memory.views();
    expect(others).toEqual([]);
    expect(memory).toMatchObject({ text: 'plays chess', about: 'person', name: 'Mina' });
    const words = await s.request(`GET /memories/${memory?.id}/words`);
    expect(words.body).toMatchObject({
      items: [{ text: 'A friend plays chess' }, { text: 'That is Mina' }],
    });
    expect(s.tool('remember').run({ ...args, text: 'plays go' }, call)).toMatchObject({
      isError: true,
    });
  });

  it('knows the new one by the old name until the answer is written, and hides nothing for it', () => {
    const s = remembering();
    s.tool('remember').run({ text: 'Likes tea', about: 'me' }, s.call({ turn: 'turn-1' }));
    const [old] = s.ports.memory.views();
    const call = s.call({ turn: 'turn-2' });
    s.talk.say('person', 'I like coffee now', 'turn-2');
    const replaces = call.refs.ref('m', old?.id ?? '');
    s.tool('remember').run({ text: 'Likes juice', about: 'me', replaces }, call);
    const [between] = s.ports.memory.views();
    const ref = call.refs.ref('m', between?.id ?? '');
    s.tool('remember').run({ text: 'Likes coffee', about: 'me', replaces: ref }, call);
    s.ports.memory.link([old?.id ?? ''], 'turn-2', 'used');
    expect(s.talk.read()).toEqual(['I like coffee now']);
    expect(s.world.alarm).toBeNull();
    expect(s.ports.memory.views()).toMatchObject([{ text: 'Likes coffee', words: true }]);
  });

  it('never keeps a secret, and lets the person know why', () => {
    const s = remembering();
    for (const text of korean.secrets) {
      const outcome = s.tool('remember').run({ text, about: 'other', asked: true }, s.call());
      expect(outcome).toMatchObject({ isError: true });
      expect(outcome.output).toContain('never kept');
      expect(outcome.output).not.toContain(text);
    }
    for (const text of korean.notSecrets)
      expect(s.tool('remember').run({ text, about: 'other' }, s.call()).isError).toBeUndefined();
    expect(s.texts()).toEqual(korean.notSecrets);
  });

  it.each(korean.secretNames)(
    'keeps no secret that is spread over the name and the text: %s, %s',
    async (name, text) => {
      const s = remembering();
      const args = { name, text, about: 'place', asked: true };
      expect(s.tool('remember').run(args, s.call())).toMatchObject({ isError: true });
      expect(
        (await s.request('POST /memories', { body: { name, text, about: 'place' } })).status,
      ).toBe(400);
      expect(s.tables()).not.toContain(text);
    },
  );

  it('keeps health, faith, politics and the like only when they ask for it', () => {
    const s = remembering();
    for (const text of korean.private) {
      const refused = s.tool('remember').run({ text, about: 'me' }, s.call());
      expect(refused).toMatchObject({ isError: true });
      expect(
        s.tool('remember').run({ text, about: 'me', asked: true }, s.call()).memories,
      ).toHaveLength(1);
    }
    expect(s.texts()).toEqual(korean.private);
  });

  it('tells the model what is wrong with what it gave', () => {
    const s = remembering();
    for (const args of [
      { about: 'me' },
      { text: 'x'.repeat(LIMITS.memoryChars + 1), about: 'me' },
      { text: 'A friend', about: 'people' },
      { text: 'A friend', about: 'person' },
      { text: 'Likes tea', about: 'me', replaces: 'm9' },
    ])
      expect(s.tool('remember').run(args, s.call())).toMatchObject({ isError: true });
    expect(s.texts()).toEqual([]);
  });
});

describe('forget', () => {
  it('names what it would delete, so that many can be asked about together', () => {
    const s = knowing();
    const call = s.call();
    const ids = s.ports.memory.views().map(({ id }) => id);
    const refs = ids.map((id) => call.refs.ref('m', id));
    expect(s.tool('forget').many?.({ refs: [refs[0], refs[0], refs[2], 'm99'] }, call)).toEqual({
      what: 'memories',
      does: 'remove',
      ids: [ids[0], ids[2]],
    });
    expect(s.tool('forget').many?.({ refs: ['m99'] }, call)).toBeUndefined();
  });

  it('deletes by short name; no later run reads where it came from or where that was asked', () => {
    const s = remembering();
    s.talk.say('person', 'I like tea', 'turn-1');
    s.tool('remember').run({ text: 'Likes tea', about: 'me' }, s.call());
    const call = s.call({ run: 'run-2', turn: 'turn-2' });
    s.talk.say('person', 'Forget that I like tea', 'turn-2');
    const ref = call.refs.ref('m', s.ports.memory.views()[0]?.id ?? '');
    const outcome = s.tool('forget').run({ refs: [ref] }, call);
    expect(outcome.output).toContain('Deleted: m1.');
    expect(s.texts()).toEqual([]);
    expect(s.talk.read()).toEqual([]);
    expect(s.talk.seen()).toHaveLength(2);
    expect(s.tool('forget').run({ refs: [ref] }, call)).toMatchObject({ isError: true });
  });
});
