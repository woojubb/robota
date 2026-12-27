import { describe, expect, it } from 'vitest';

import type { IItem } from '../../../shared/contract';
import { stage, type IStageOptions } from '../../__tests__/stage';
import type { INewItem, IPorts } from '../../person/ports';
import korean from './__fixtures__/korean.json';

const DAY = 86_400_000;

type TChanges = { rev: number; items: IItem[] };

function setting(ports: Record<string, unknown> = {}, options: IStageOptions = {}) {
  const s = stage({ ...options, ports: ports as Partial<IPorts> });
  const add = (text: string, item: Partial<INewItem> = {}) =>
    s.ports.thread.add({ who: 'assistant', cause: 'answer', text, ...item });
  const changes = async (after: number | string = 0, query: Record<string, string> = {}) =>
    s.request<TChanges>('GET /changes', { query: { after: String(after), wait: '0', ...query } });
  const texts = (items: readonly { text: string }[]) => items.map(({ text }) => text);
  return { s, add, changes, texts, thread: () => s.ports.thread };
}
const bounds = { entries: 40, chars: 1_000, eachChars: 100 };

describe('the conversation', () => {
  it('holds an item once, in the order of saying', async () => {
    const { add, changes, texts, thread } = setting();
    const one = add('one', { id: 'same' });
    const { rev } = (await changes()).body;
    expect(add('other', { id: 'same' })).toBe(one);
    expect((await changes()).body.rev).toBe(rev);
    expect(add('two')).toBeGreaterThan(one);
    expect(texts((await changes()).body.items).slice(1)).toEqual(['one', 'two']);
    expect(thread().item(one)).toMatchObject({ pos: one, text: 'one' });
  });

  it('asks for a delivery in the same step', () => {
    const announced: unknown[] = [];
    const delivery = { announce: (...all: unknown[]) => void announced.push(all) };
    const { add } = setting({ delivery });
    const pos = add('wake up', { deliver: { urgency: 'set', at: 5 } });
    add('quiet');
    expect(announced).toEqual([[pos, 'set', 5]]);
  });

  it('names cards and memories as they are now, and shows an item again when one changed', async () => {
    const names = new Map([
      ['m1', 'drinks tea'],
      ['m2', 'yoga on Thursdays'],
    ]);
    let state = 'open';
    const { s, add, changes, thread } = setting({
      memory: {
        named: (ids: string[]) =>
          ids.flatMap((id) => (names.has(id) ? [{ id, text: names.get(id) }] : [])),
      },
      agenda: {
        next: () => undefined,
        card: (id: string, occurrence?: string) =>
          id === 'e1' ? { kind: 'entry', entry: { id, state }, occurrence } : undefined,
      },
      actions: { view: (id: string) => (id === 'a1' ? { id } : undefined) },
    });
    const pos = add('You drink tea.', {
      used: ['m1'],
      noted: ['m2'],
      cards: [
        { kind: 'entry', id: 'e1', occurrence: 'o1' },
        { kind: 'entry', id: 'lost' },
        { kind: 'action', id: 'a1' },
        { kind: 'push' },
      ],
    });
    expect(thread().item(pos)).toMatchObject({
      used: [{ id: 'm1', text: 'drinks tea' }],
      noted: [{ id: 'm2', text: 'yoga on Thursdays' }],
      cards: [
        { kind: 'entry', entry: { state: 'open' }, occurrence: 'o1' },
        { kind: 'action', action: { id: 'a1' } },
        { kind: 'push' },
      ],
    });
    expect(JSON.stringify(s.sql.all('SELECT * FROM thread'))).not.toContain('drinks tea');

    let { rev } = (await changes()).body;
    const again = async (change: () => void) => {
      change();
      const news = (await changes(rev)).body;
      ({ rev } = news);
      return news.items;
    };
    names.delete('m1');
    const [item] = await again(() => thread().refresh('memory', 'm1'));
    expect(item).toMatchObject({ pos });
    expect(item).not.toHaveProperty('used');
    state = 'done';
    expect(await again(() => thread().refresh('entry', 'e1'))).toMatchObject([{ pos }]);
    expect(await again(() => thread().refresh('action', 'a1'))).toMatchObject([{ pos }]);
    expect(await again(() => thread().refresh('action', 'e1'))).toEqual([]);
    const changed = await again(() =>
      thread().amend(pos, { undelivered: true, cards: [{ kind: 'push' }] }),
    );
    expect(changed).toMatchObject([{ undelivered: true, cards: [{ kind: 'push' }] }]);
    expect(await again(() => thread().refresh('entry', 'e1'))).toEqual([]);
    expect(await again(() => thread().refresh('memory', 'm2'))).toMatchObject([{ pos }]);
  });
});

describe('a reader', () => {
  it('learns everything after its number, removals included, and nothing twice', async () => {
    const { add, changes, thread } = setting();
    const [one, two] = [add('one'), add('two')];
    const { rev } = (await changes()).body;
    expect((await changes(rev)).body.items).toEqual([]);
    expect(thread().remove([one, 999])).toBe(1);
    expect(thread().remove([one])).toBe(0);
    add('three');
    const news = (await changes(rev)).body;
    expect(news.items).toMatchObject([
      { pos: one, who: 'gone', text: '' },
      { who: 'assistant', text: 'three' },
    ]);
    expect((await changes(news.rev)).body.items).toEqual([]);
    expect(thread().item(one)).toBeUndefined();
    expect(thread().item(two)).toBeDefined();
  });

  it('is followed by what waits for the person in a removed item', () => {
    const forgotten: unknown[] = [];
    const { add, thread } = setting({
      actions: { view: () => undefined, forget: (ids: string[]) => void forgotten.push(ids) },
    });
    const pos = add('Shall I send it?', { cards: [{ kind: 'action', id: 'a1' }] });
    thread().remove([add('plain')]);
    thread().remove([pos]);
    expect(forgotten).toEqual([['a1']]);
  });

  it('learns of a removal for thirty days', async () => {
    const { s, add, changes, thread } = setting();
    const [one, two] = [add('one'), add('two')];
    thread().remove([one]);
    s.world.now += 29 * DAY;
    thread().remove([two]);
    expect((await changes()).body.items.filter(({ who }) => who === 'gone')).toHaveLength(2);
    s.world.now += 2 * DAY;
    thread().remove([]);
    expect((await changes()).body.items.filter(({ who }) => who === 'gone')).toHaveLength(1);
  });

  it('that was away for long gets everything in parts, never half of one change', async () => {
    const { s, add, changes } = setting();
    for (let n = 0; n < 150; n += 1) add(`a${n}`);
    s.core.change(() => {
      for (let n = 0; n < 100; n += 1) add(`b${n}`);
    });
    s.core.change(() => {
      for (let n = 0; n < 250; n += 1) add(`c${n}`);
    });
    const got = new Set<number>();
    const sizes: number[] = [];
    let after = 0;
    for (;;) {
      const { rev, items } = (await changes(after)).body;
      if (items.length === 0) break;
      sizes.push(items.length);
      for (const { pos } of items) got.add(pos);
      expect(rev).toBeGreaterThan(after);
      after = rev;
    }
    expect(sizes).toEqual([151, 100, 250]);
    expect(got.size).toBe(501);
  });

  it('waits for the next change, is looking meanwhile, and was here', async () => {
    const looks: unknown[] = [];
    const delivery = {
      looking: (...all: unknown[]) => void looks.push(all),
      announce: () => undefined,
    };
    const { s, add, changes, texts } = setting({ delivery });
    const { rev } = (await changes()).body;
    s.world.now += 5_000;
    const waiting = changes(rev, { wait: '90', looking: '1' });
    add('news');
    expect(texts((await waiting).body.items)).toEqual(['news']);
    await changes(0, { looking: '0' });
    expect(looks.slice(1)).toEqual([
      ['session-1', s.world.now + 30_000],
      ['session-1', s.world.now],
    ]);
    expect(s.ports.profile.lastVisit()).toBe(s.world.now);
  });

  it('is refused with a number that is none', async () => {
    const { s, changes } = setting();
    for (const after of ['', '-1', '1.5', 'x', '9'.repeat(16)])
      expect((await changes(after)).status).toBe(400);
    expect((await changes(0, { wait: 'long' })).status).toBe(400);
    expect((await s.request('GET /changes', { query: {} })).status).toBe(400);
    expect((await s.request('GET /thread', { query: { before: 'x' } })).status).toBe(400);
  });

  it('turns back page by page', async () => {
    const { s, add, texts, thread } = setting();
    const positions = Array.from({ length: 70 }, (_, n) => add(`n${n}`));
    thread().remove(positions.slice(60, 62));
    const page = async (query: Record<string, string>) =>
      (await s.request<{ items: IItem[]; more: boolean }>('GET /thread', { query })).body;
    const last = await page({});
    expect([last.items.length, last.more, last.items.at(-1)?.text]).toEqual([50, true, 'n69']);
    const before = await page({ before: String(last.items[0]?.pos) });
    expect([before.items.length, before.more]).toEqual([19, false]);
    expect(texts(before.items).at(-1)).toBe('n17');
  });
});

describe('what a run or a search reads', () => {
  it('is what was said before, the oldest first, as much as fits', () => {
    const { add, texts, thread } = setting();
    for (const text of ['a'.repeat(300), 'b'.repeat(50), 'c'.repeat(50)]) add(text);
    const history = (bound: Partial<typeof bounds>) =>
      texts(thread().history({ ...bounds, ...bound })).map((text) => text[0]! + text.length);
    expect(history({ chars: 200 })).toEqual(['a100', 'b50', 'c50']);
    expect(history({ chars: 199 })).toEqual(['b50', 'c50']);
    expect(history({ entries: 1 })).toEqual(['c50']);
  });

  it('leaves out words that still want their answer, whoever asks', () => {
    let turn: unknown;
    const { add, texts, thread } = setting({ turns: { view: () => turn } });
    const said = { who: 'person', cause: 'said' } as const;
    add('answered question', { ...said, turn: 't1' });
    add('answer', { turn: 't1' });
    const now = add('question', said);
    add('waiting question', said);
    expect(texts(thread().waiting())).toEqual(['question', 'waiting question']);
    thread().take([now], 't2');
    turn = { id: 't2', state: 'working' };
    expect(texts(thread().waiting())).toEqual(['waiting question']);
    expect(texts(thread().history(bounds)).slice(1)).toEqual(['answered question', 'answer']);
    expect(texts(thread().find(['question'], 9))).toEqual(['answered question']);
    turn = { id: 't2', state: 'failed' };
    expect(texts(thread().history(bounds)).at(-1)).toBe('question');
  });

  it('holds nothing that was hushed or removed, nor what is said later in a hushed turn', () => {
    const { add, texts, thread } = setting();
    add('I drink no coffee', { who: 'person', cause: 'said', turn: 't1' });
    add('No coffee then', { turn: 't1' });
    const other = add('Coffee is a plant', { turn: 't2' });
    expect(texts(thread().find(['COFFEE'], 9))).toEqual([
      'Coffee is a plant',
      'No coffee then',
      'I drink no coffee',
    ]);
    expect(texts(thread().find(['COFFEE'], 1))).toEqual(['Coffee is a plant']);
    thread().hush(['t1']);
    thread().remove([other]);
    add('Still no coffee', { turn: 't1' });
    expect(thread().find(['coffee'], 9)).toEqual([]);
    expect(texts(thread().history(bounds))).toHaveLength(1);
    expect(texts(thread().ofTurns(['t1']))).toHaveLength(3);
    expect(thread().find([], 9)).toEqual([]);
  });
});

describe('finding an earlier message', () => {
  const route = 'POST /thread/search';
  const search = (s: ReturnType<typeof stage>, text: unknown) =>
    s.request<{ matches: Pick<IItem, 'pos' | 'who' | 'text' | 'at'>[] }>(route, { body: { text } });

  it('finds a literal phrase outside the loaded page and sends only the words around it', async () => {
    const { s, add } = setting();
    const mine = add('Train tickets 50%_off', {
      who: 'person', cause: 'said', turn: 'one', id: 'internal-identifier',
    });
    const reply = add('Train tickets 50%_off are available.', {
      turn: 'one', sources: [{ title: 'Extra', url: 'https://example.org/private' }],
    });
    add('Train tickets 5000 off');
    add('50%_off on tickets, train details');
    const old = add('a'.repeat(500) + korean.phrase + 'b'.repeat(500));
    for (let i = 0; i < 60; i += 1) add('A later message');
    const before = s.core.revs();
    const at = new Date(s.world.now).toISOString();
    const result = await search(s, '  train TICKETS 50%_off ');
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ matches: [
      { pos: reply, who: 'assistant', at, text: 'Train tickets 50%_off are available.' },
      { pos: mine, who: 'person', at, text: 'Train tickets 50%_off' },
    ] });
    const hit = (await search(s, korean.phrase)).body.matches[0];
    expect(hit?.pos).toBe(old);
    expect(hit?.text).toContain(korean.phrase);
    expect(hit?.text.length).toBeLessThan(256);
    expect(s.core.revs()).toEqual(before);
    expect(s.platform.runs.size).toBe(0);
    expect((await search(stage(), korean.phrase)).body.matches).toEqual([]);
  });

  it('finds an accented place name literally and keeps its excerpt aligned after dotted capitals', async () => {
    const { s, add } = setting();
    const pos = add('Train from Évry');
    const longer = add('İ'.repeat(80) + 'Train from Évry' + 'x'.repeat(80));
    const matches = (await search(s, 'Évry')).body.matches;
    expect(matches.map((hit) => hit.pos)).toEqual([longer, pos]);
    expect(matches[0]?.text).toContain('Train from Évry');
    expect((await search(s, 'train FROM Évry')).body.matches).toHaveLength(2);
  });

  it('excludes removed, hushed, queued and unfinished words', async () => {
    const { s, add, thread } = setting({ turns: { view: () => ({ id: 'active', state: 'working' }) } });
    thread().remove([add('private message')]);
    add('private message', { turn: 'forgotten' });
    thread().hush(['forgotten']);
    add('private message', { who: 'person', cause: 'said' });
    add('private message', { who: 'person', cause: 'said', turn: 'active' });
    expect((await search(s, 'private message')).body).toEqual({ matches: [] });
  });

  it('bounds the query and returns only the newest twenty matches', async () => {
    const { s, add } = setting();
    for (const invalid of [null, 1, '  ', 'x'.repeat(101), 'a\0b'])
      expect((await search(s, invalid)).status).toBe(400);
    const positions = Array.from({ length: 22 }, () => add('another ticket'));
    expect((await search(s, 'ticket')).body.matches.map(({ pos }) => pos))
      .toEqual(positions.reverse().slice(0, 20));
  });
});

describe("the app's own words about what happened", () => {
  it('are told apart from what the assistant said itself, for a run and for a search', () => {
    const { add, thread } = setting();
    add('It is for nine.', { turn: 't1' });
    add('The mail went out at nine.', { cause: 'notice' });
    add('Your reminder for nine: tea.', { cause: 'reminder' });
    add('At nine?', { who: 'person', cause: 'said', turn: 't2' });
    const reports = [undefined, true, true, undefined];
    expect(
      thread()
        .history(bounds)
        .slice(1)
        .map(({ report }) => report),
    ).toEqual(reports);
    expect(
      thread()
        .find(['nine'], 9)
        .map(({ report }) => report)
        .reverse(),
    ).toEqual(reports);
  });
});

describe('hushing', () => {
  const said = { who: 'person', cause: 'said' } as const;

  it('reaches what is added to a turn later, also when nothing stood in it yet', () => {
    const { add, texts, thread } = setting();
    thread().hush(['t1']);
    add('Told in the morning', { turn: 't1' });
    add('Another', { turn: 't2' });
    expect(texts(thread().history(bounds)).slice(1)).toEqual(['Another']);
  });

  it('of everything takes what was said up to now, with and without a turn, and what is under way', () => {
    const { s, add, texts, thread } = setting({ turns: { view: () => undefined } });
    add('You drink tea', { turn: 't1' });
    add('Time for tea');
    const waiting = add('More tea', said);
    s.sql.run(
      "INSERT INTO turns (id, lane, state, run, give_up_at) VALUES ('t2', 'own', 'sent', 'r', 0)",
    );
    thread().hush('all');
    expect(thread().history(bounds)).toEqual([]);
    expect(thread().find(['tea'], 9)).toEqual([]);
    add('Tea this morning', { turn: 't2' });
    expect(texts(thread().waiting())).toEqual(['More tea']);
    thread().take([waiting], 't3');
    add('About your tea', { turn: 't3' });
    expect(thread().history(bounds)).toEqual([]);
    add('New words', { ...said, turn: 't4' });
    add('New answer', { turn: 't4' });
    expect(texts(thread().history(bounds))).toEqual(['New words', 'New answer']);
    expect(thread().ofTurns(['t1', 't2', 't3'])).toHaveLength(4);
  });
});

describe('the download', () => {
  it('has every word and where it came from', () => {
    const { s, add, thread } = setting();
    const sources = [{ title: 'Tea', url: 'https://tea.example' }];
    add('Found it', { sources });
    thread().remove([add('gone')]);
    const part = s.person.features.find(({ name }) => name === 'thread');
    const { conversation } = part?.export?.() as { conversation: unknown[] };
    expect(conversation).toHaveLength(2);
    expect(conversation[1]).toEqual({
      who: 'assistant',
      text: 'Found it',
      at: '2026-12-19T00:41:00.000Z',
      sources,
    });
  });
});
