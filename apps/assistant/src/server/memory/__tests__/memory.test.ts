import { describe, expect, it } from 'vitest';

import { LIMITS, type IMemoryInput, type IMemoryView } from '../../../shared/contract';
import korean from './__fixtures__/korean.json';
import { remembering } from './stand-ins';

type TStage = ReturnType<typeof remembering>;
const add = async (s: TStage, body: unknown) =>
  s.request<{ memory: IMemoryView }>('POST /memories', { body });
const written = async (s: TStage, body: IMemoryInput) => (await add(s, body)).body.memory;

describe('the memories of a person', () => {
  it('shows what they wrote, by topic, with where it came from', async () => {
    const s = remembering();
    await add(s, { about: 'person', name: ' Mina ', text: ' a  friend from school' });
    await add(s, { about: 'me', text: 'Works in Seoul', name: 'ignored' });
    expect((await s.request('GET /memories')).body).toEqual({
      memories: [
        expect.objectContaining({ about: 'me', text: 'Works in Seoul', from: 'written' }),
        expect.objectContaining({ about: 'person', name: 'Mina', text: 'a friend from school' }),
      ],
    });
    expect(s.ports.memory.views()[0]).not.toHaveProperty('name');
    expect(s.ports.memory.views()[0]).toMatchObject({ words: false, at: expect.any(String) });
  });

  it('moves the number by which a page knows that the list changed', async () => {
    const s = remembering();
    const before = s.core.revs().memory;
    const { id } = await written(s, { about: 'me', text: 'Likes tea' });
    const added = s.core.revs().memory;
    await s.request(`DELETE /memories/${id}`);
    expect([added > before, s.core.revs().memory > added]).toEqual([true, true]);
  });

  it('says no to what it cannot keep, and keeps nothing of it', async () => {
    const s = remembering();
    for (const body of [
      {},
      { about: 'me', text: ' ' },
      { about: 'me', text: 'x'.repeat(LIMITS.memoryChars + 1) },
      { about: 'pets', text: 'A cat' },
      { about: 'person', text: 'A friend' },
      { about: 'person', name: 'x'.repeat(LIMITS.nameChars + 1), text: 'A friend' },
      ...korean.secrets.map((text) => ({ about: 'other', text })),
    ])
      expect((await add(s, body)).status).toBe(400);
    expect((await s.request('PUT /memories/none', { body: { text: 'x' } })).status).toBe(404);
    expect((await s.request('GET /memories/none/words')).status).toBe(404);
    expect((await s.request('DELETE /memories/none')).status).toBe(404);
    expect(s.texts()).toEqual([]);
  });

  it('keeps a person and a place of one name apart, and one person however they are written', async () => {
    const s = remembering();
    await add(s, { about: 'person', name: 'Paris', text: 'a cousin' });
    await add(s, { about: 'place', name: 'Paris', text: 'a city to see' });
    await add(s, { about: 'person', name: 'me', text: 'a band' });
    await add(s, { about: 'me', text: 'Likes tea' });
    for (const name of korean.spacedName) await add(s, { about: 'person', name, text: name });
    const views = s.ports.memory.views().map(({ about, name, text }) => [about, name, text]);
    expect(views).toContainEqual(['person', 'Paris', 'a cousin']);
    expect(views).toContainEqual(['place', 'Paris', 'a city to see']);
    expect(views).toContainEqual(['person', 'me', 'a band']);
    expect(views).toContainEqual(['me', undefined, 'Likes tea']);
    const [first = '', second = ''] = korean.spacedName;
    expect(views).toContainEqual(['person', first, second]);
  });

  it('puts a correction in the place of the old sentence, which is nowhere any more', async () => {
    const s = remembering();
    const [old = '', now = ''] = korean.corrected;
    const call = s.call();
    s.talk.say('person', old, call.turn);
    s.tool('remember').run({ text: old, about: 'me' }, call);
    const [before] = s.ports.memory.views();
    const { body, status } = await s.request<{ memory: IMemoryView }>(
      `PUT /memories/${before?.id}`,
      { body: { text: now } },
    );
    expect(status).toBe(200);
    expect(body.memory).toMatchObject({ text: now, about: 'me', from: 'written', words: true });
    expect(s.texts()).toEqual([now]);
    expect(s.tables()).not.toContain(old);
    expect(s.talk.refreshed).toEqual([before?.id]);
    const words = await s.request(`GET /memories/${body.memory.id}/words`);
    expect(words.body).toMatchObject({ items: [{ text: old }] });
  });

  it('leaves a memory as it was when the correction is refused or says the same', async () => {
    const s = remembering();
    const memory = await written(s, { about: 'place', name: 'Home', text: 'by the river' });
    const put = (text: string) => s.request(`PUT /memories/${memory.id}`, { body: { text } });
    expect((await put('password: abc')).status).toBe(400);
    expect((await put('by  the river ')).body).toEqual({ memory });
    expect(s.ports.memory.views()).toEqual([memory]);
  });

  it('keeps as many as it says, and a correction needs no room', async () => {
    const s = remembering();
    for (let n = 0; n < LIMITS.memories; n += 1)
      await add(s, { about: 'other', text: `Fact ${n}` });
    expect((await add(s, { about: 'me', text: 'One more' })).status).toBe(422);
    const [first] = s.ports.memory.views();
    const put = await s.request(`PUT /memories/${first?.id}`, { body: { text: 'Another fact' } });
    expect(put.status).toBe(200);
    expect(s.texts()).toHaveLength(LIMITS.memories);
  });

  it('is still there after a restart, and gives new ones an id of their own', async () => {
    const s = remembering();
    const first = await written(s, { about: 'me', text: 'Likes tea' });
    s.restart();
    const second = await written(s, { about: 'me', text: 'Likes walks' });
    expect(second.id).not.toBe(first.id);
    expect(s.texts()).toEqual(['Likes tea', 'Likes walks']);
  });

  it('shows nothing of a change that was taken back, also not after the next one', async () => {
    const s = remembering();
    expect(() =>
      s.core.change(() => {
        s.tool('remember').run({ text: 'Likes tea', about: 'me' }, s.call());
        expect(s.texts()).toEqual(['Likes tea']);
        throw new Error('taken back');
      }),
    ).toThrow('taken back');
    expect(s.texts()).toEqual([]);
    await add(s, { about: 'me', text: 'Likes walks' });
    expect(s.texts()).toEqual(['Likes walks']);
  });

  it('stands in the download', async () => {
    const s = remembering();
    await add(s, { about: 'person', name: 'Mina', text: 'a friend' });
    expect((await s.request('GET /export')).body).toMatchObject({
      memories: [{ about: 'person', name: 'Mina', text: 'a friend', from: 'written' }],
    });
  });
});

describe('what a run is told', () => {
  it('is all of it while it fits, with the name where the sentence lacks it', async () => {
    const s = remembering();
    await add(s, { about: 'person', name: 'Mina', text: 'a friend from school' });
    await add(s, { about: 'person', name: 'Tom', text: 'Tom plays chess' });
    await add(s, { about: 'me', text: 'Likes tea' });
    const told = s.ports.memory.forRun('anything', 1_000);
    expect(told.map(({ text }) => text)).toEqual([
      'Likes tea',
      'Mina, a friend from school',
      'Tom plays chess',
    ]);
    expect(s.ports.memory.named([told[2]?.id ?? '', 'gone', told[0]?.id ?? ''])).toEqual([
      told[2],
      told[0],
    ]);
  });

  it('is otherwise the person and their routines first, then what is nearest to the words', async () => {
    const s = remembering();
    await add(s, { about: 'me', text: 'Works in Seoul' });
    await add(s, { about: 'routine', text: 'Yoga on Thursday' });
    for (let n = 0; n < 40; n += 1)
      await add(s, { about: 'other', text: `Book number ${n} is blue` });
    await add(s, { about: 'person', name: 'Mina', text: 'plays the violin' });
    const told = s.ports.memory.forRun('When does Mina play?', 120).map(({ text }) => text);
    expect(told).toEqual(['Works in Seoul', 'Yoga on Thursday', 'Mina, plays the violin']);
  });

  it('leaves room for others when there is much about the person alone', async () => {
    const s = remembering();
    for (let n = 0; n < 40; n += 1) await add(s, { about: 'me', text: `Likes colour number ${n}` });
    await add(s, { about: 'person', name: 'Mina', text: 'plays the violin' });
    const told = s.ports.memory.forRun('Mina', 300).map(({ text }) => text);
    expect(told).toContain('Mina, plays the violin');
    expect(told.join('').length).toBeLessThanOrEqual(300);
    expect(told.length).toBeGreaterThan(8);
  });

  it('names the people that must not leave with a search, and no places: one asks for their weather', async () => {
    const s = remembering();
    await add(s, { about: 'person', name: 'Mina', text: 'a friend' });
    await add(s, { about: 'person', name: 'Mina', text: 'plays the violin' });
    await add(s, { about: 'place', name: 'Blue Door', text: 'the usual cafe' });
    await add(s, { about: 'me', text: 'Likes tea' });
    expect(s.ports.memory.names()).toEqual(['Mina']);
  });
});
