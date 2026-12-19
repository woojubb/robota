import { describe, expect, it } from 'vitest';

import type { IItem } from '../../../shared/contract';
import { remembering } from './stand-ins';

const DAY_MS = 86_400_000;
const FACT = 'Likes green tea';

/** Said in one turn, used in another; a third has nothing to do with it. */
function told() {
  const s = remembering();
  const call = s.call({ turn: 'noted' });
  s.talk.say('person', 'I like green tea', 'noted');
  s.talk.say('assistant', 'I will remember that.', 'noted');
  s.tool('remember').run({ text: FACT, about: 'me' }, call);
  const id = s.ports.memory.views()[0]?.id ?? '';
  s.talk.say('person', 'What should I order?', 'used');
  s.talk.say('assistant', 'Green tea, as you like it.', 'used');
  s.ports.memory.link([id], 'used', 'used');
  s.talk.say('person', 'Is it raining?', 'other');
  s.world.now += 1_000;
  return { ...s, id };
}

describe('deleting a memory', () => {
  it('takes it out of every table, and no run reads its messages again; the person still does', async () => {
    const s = told();
    expect((await s.request(`DELETE /memories/${s.id}`, { query: { words: '0' } })).body).toEqual({
      removed: 0,
    });
    expect(s.texts()).toEqual([]);
    expect(s.tables()).not.toContain(FACT);
    expect(s.tables()).not.toContain(s.id);
    expect(s.talk.read()).toEqual(['Is it raining?']);
    expect(s.talk.seen()).toHaveLength(5);
    expect(s.talk.refreshed).toEqual([s.id]);
  });

  it('takes exactly the messages with it that the preview showed', async () => {
    const s = told();
    const { body } = await s.request<{ items: IItem[] }>(`GET /memories/${s.id}/words`);
    expect(body.items).toHaveLength(4);
    const before = s.talk.seen();
    expect((await s.request(`DELETE /memories/${s.id}`, { query: { words: '1' } })).body).toEqual({
      removed: 4,
    });
    const shown = body.items.map(({ text }) => text);
    expect(s.talk.seen()).toEqual(before.filter((text) => !shown.includes(text)));
  });

  it('leaves another memory of the same turn, which then has no messages', async () => {
    const s = told();
    s.tool('remember').run({ text: 'Dislikes milk', about: 'me' }, s.call({ turn: 'noted' }));
    await s.request(`DELETE /memories/${s.id}`, { query: { words: '1' } });
    expect(s.ports.memory.views()).toMatchObject([{ text: 'Dislikes milk', words: false }]);
  });

  it('is finished by the alarm when the conversation could not be reached', async () => {
    const s = told();
    s.talk.breakDown();
    await s.request(`DELETE /memories/${s.id}`, { query: { words: '1' } });
    expect(s.texts()).toEqual([]);
    expect(s.talk.seen()).toHaveLength(5);
    expect(s.world.alarm).not.toBeNull();
    await s.until(s.world.now + 60_000);
    expect(s.talk.seen()).toEqual(['Is it raining?']);
    expect(s.world.alarm).toBeNull();
    expect(JSON.stringify(s.world.logs)).not.toMatch(/tea|reach/iu);
  });

  it('is finished after a restart as well', async () => {
    const s = told();
    s.talk.breakDown();
    await s.request(`DELETE /memories/${s.id}`);
    s.restart();
    Object.assign(s.ports.thread, s.talk.port);
    s.person.wake();
    expect(s.talk.read()).toEqual(['Is it raining?']);
  });

  it('reaches the answer of a turn that ends only afterwards', async () => {
    const s = told();
    s.talk.say('person', 'And for breakfast?', 'late');
    await s.request(`DELETE /memories/${s.id}`);
    s.core.change(() => {
      s.ports.memory.link([s.id], 'late', 'used');
      s.talk.say('assistant', 'Green tea again.', 'late');
    });
    await s.until(s.world.now + 1_000);
    expect(s.talk.read()).toEqual(['Is it raining?']);
    expect(s.tables()).not.toContain(s.id);
  });
});

describe('deleting all memories', () => {
  it('asks for a confirmation, and then hides everything that was said so far', async () => {
    const s = told();
    expect((await s.request('DELETE /memories', { body: {} })).status).toBe(400);
    expect(s.texts()).toHaveLength(1);
    expect((await s.request('DELETE /memories', { body: { confirm: true } })).body).toEqual({
      removed: 1,
    });
    expect(s.texts()).toEqual([]);
    expect(s.talk.read()).toEqual([]);
    expect(s.talk.seen()).toHaveLength(5);
    s.talk.say('person', 'Hello again', 'next');
    expect(s.talk.read()).toEqual(['Hello again']);
  });

  it('hides what the assistant said by itself as well, also when the alarm has to finish it', async () => {
    const s = told();
    s.talk.say('assistant', 'You have yoga and green tea today.');
    s.talk.breakDown();
    await s.request('DELETE /memories', { body: { confirm: true } });
    expect(s.texts()).toEqual([]);
    expect(s.talk.read()).not.toEqual([]);
    await s.until(s.world.now + 60_000);
    expect(s.talk.read()).toEqual([]);
  });
});

describe('the messages a memory says it has', () => {
  const words = (s: ReturnType<typeof told>) => s.ports.memory.views().map((view) => view.words);
  const gone = (s: ReturnType<typeof told>, ...turns: string[]) =>
    s.talk.port.remove(s.talk.port.ofTurns(turns).map(({ pos }) => pos));

  it('are those that are left when the person removed some of them', async () => {
    const s = told();
    gone(s, 'noted');
    expect(words(s)).toEqual([true]);
    const preview = async () =>
      (await s.request<{ items: IItem[] }>(`GET /memories/${s.id}/words`)).body.items;
    expect(await preview()).toHaveLength(2);
    gone(s, 'used');
    expect(words(s)).toEqual([false]);
    expect(await preview()).toEqual([]);
    expect(
      (await s.request(`PUT /memories/${s.id}`, { body: { text: 'Tea' } })).body,
    ).toMatchObject({ memory: { words: false } });
  });

  it('are asked for once, however many memories there are', () => {
    const s = told();
    for (let n = 0; n < 200; n += 1) {
      s.talk.say('person', `fact${n}`, `turn-${n}`);
      s.tool('remember').run({ text: `fact${n}`, about: 'other' }, s.call({ turn: `turn-${n}` }));
    }
    gone(s, 'turn-7');
    let asked = 0;
    const { ofTurns } = s.talk.port;
    s.ports.thread.ofTurns = (turns) => {
      asked += 1;
      return ofTurns(turns);
    };
    const views = s.ports.memory.views();
    expect(views.filter((view) => !view.words).map(({ text }) => text)).toEqual(['fact7']);
    expect(asked).toBeLessThanOrEqual(2);
  });
});

describe('what was approved on a card', () => {
  it('deletes what is still there and names the rest', () => {
    const s = told();
    const many = { what: 'memories', does: 'remove', ids: [s.id, 'gone'] } as const;
    expect(s.ports.memory.applyMany({ ...many, ids: [...many.ids] })).toEqual({
      done: [s.id],
      left: ['gone'],
    });
    expect(s.talk.read()).toEqual(['Is it raining?']);
    expect(s.ports.memory.applyMany({ ...many, ids: [...many.ids] }).done).toEqual([]);
  });
});

describe('a run that began before something was deleted', () => {
  it('keeps nothing more, also when its answer takes long; a later one does', async () => {
    const s = told();
    const before = s.call({ run: 'before' });
    await s.request(`DELETE /memories/${s.id}`);
    s.world.now += DAY_MS / 4;
    const fact = { text: FACT, about: 'me' };
    expect(s.tool('remember').run(fact, before)).toMatchObject({ isError: true });
    expect(s.texts()).toEqual([]);
    expect(s.tool('remember').run(fact, s.call({ run: 'after' })).isError).toBeUndefined();
  });

  it('keeps nothing more when the person corrected something by hand meanwhile', async () => {
    const s = told();
    const before = s.call({ run: 'before' });
    await s.request(`PUT /memories/${s.id}`, { body: { text: FACT } });
    expect(
      s.tool('remember').run({ text: 'Likes rain', about: 'me' }, before).isError,
    ).toBeUndefined();
    await s.request(`PUT /memories/${s.ports.memory.views()[0]?.id}`, {
      body: { text: 'Likes coffee' },
    });
    expect(s.tool('remember').run({ text: FACT, about: 'me' }, before)).toMatchObject({
      isError: true,
    });
  });

  it('may keep something else when it deleted by itself', () => {
    const s = told();
    const call = s.call({ run: 'one' });
    const ref = call.refs.ref('m', s.id);
    s.tool('forget').run({ refs: [ref] }, call);
    s.tool('remember').run({ text: 'Drinks coffee', about: 'me' }, call);
    expect(s.texts()).toEqual(['Drinks coffee']);
  });
});
