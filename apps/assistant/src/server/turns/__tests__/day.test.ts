/**
 * The first day of a person, with every part as it is: only the platform is scripted, and what goes out to
 * browsers and mailboxes is kept. Whatever is lost on the way, the conversation is the same in the end.
 */
import { createPlatform } from '@robota-sdk/service-kit';
import { describe, expect, it } from 'vitest';

import type { IItem, IMemoryView, IStart } from '../../../shared/contract';
import { deviceInput } from '../../delivery/__tests__/conversation';
import { stage } from '../../__tests__/stage';
import { createPlatformRuns } from '../../platform-runs';
import { createLosing } from './losing';

const MINUTE = 60_000;
const EIGHT = Date.parse('2026-12-19T23:00:00Z');
const NINE = Date.parse('2026-12-20T00:00:00Z');

const said = {
  told: 'I drink no coffee. Remind me of the tax papers tomorrow at nine.',
  kept: 'Kept. I will remind you on Sunday at 9 a.m.',
  morning: 'Tell me every morning at eight what the day holds.',
  set: 'You will hear from me every morning at eight.',
  briefing: 'Good morning. At nine the tax papers, with tea instead of coffee.',
};
const script = ({ input }: { input: string }) => {
  if (input === said.told)
    return [
      {
        calls: [
          { name: 'remember', arguments: { text: 'drinks no coffee', about: 'me' } },
          {
            name: 'add_entry',
            arguments: { kind: 'remind', title: 'Tax papers', date: '2026-12-20', time: '09:00' },
          },
        ],
      },
      { output: said.kept },
    ];
  if (input === said.morning)
    return [
      { calls: [{ name: 'set_preference', arguments: { briefing: { on: true, at: '08:00' } } }] },
      { output: said.set },
    ];
  return input.startsWith('The day:')
    ? [{ output: `${said.briefing} [m1]` }]
    : [{ fail: 'failed' }];
};

function living() {
  const losing = createLosing();
  const { through } = losing;
  const reach = {
    baseUrl: 'https://platform.test',
    key: 'key',
    pause: () => Promise.resolve(),
    fetch: ((input: URL, init: RequestInit) =>
      through(`${init.method} ${input.pathname.replace(/runs\/[^/]+/u, 'run')}`, () =>
        s.fetch(input, init),
      )) as typeof fetch,
  };
  const s: ReturnType<typeof stage> = stage({
    locale: 'en',
    host: { platform: Object.assign(createPlatform(reach), createPlatformRuns(reach)) },
  });
  const { push, mail, service } = { ...s.host, service: { ...s.host.service } };
  Object.assign(s.host, {
    push: (...all: Parameters<typeof push>) => through('push', () => push(...all)),
    mail: (...all: Parameters<typeof mail>) => through('mail', () => mail(...all)),
  });
  Object.assign(s.host.service, {
    reserve: (input: Parameters<typeof service.reserve>[0]) =>
      through('reserve', () => service.reserve(input)),
    settle: (input: Parameters<typeof service.settle>[0]) =>
      through('settle', () => service.settle(input)),
  });
  s.platform.state.script = script;
  /** Until the agent can tell by itself; then this does nothing. */
  const complete = () => {
    s.ports.agent.claims ??= (text) => text.includes('on your agenda');
  };
  const { restart } = s;
  s.restart = () => {
    restart();
    complete();
  };
  complete();
  let lost: Promise<void> = new Promise(() => undefined);
  let losses = 0;

  /** Time goes on until then, over the loss of the object when there is one. */
  async function until(moment: number): Promise<void> {
    const isWhole = await Promise.race([s.until(moment).then(() => true), lost.then(() => false)]);
    if (isWhole) return;
    lost = new Promise(() => undefined);
    losses += 1;
    s.restart();
    await s.until(moment);
  }
  const answer = async <T>(route: string, input: Parameters<typeof s.request>[1] = {}) => {
    const { status, body } = await s.request<T>(route, input);
    expect(status, route).toBe(200);
    return body;
  };
  const changes = (looking: '0' | '1') =>
    answer<{ items: IItem[] }>('GET /changes', { query: { after: '0', wait: '0', looking } });

  return {
    s,
    losing,
    until,
    answer,
    losses: () => losses,
    loseAt(call: number, arrived: boolean): void {
      lost = losing.at((_call, index) => index === call, arrived);
    },
    async say(id: string, text: string): Promise<void> {
      const at = new Date(s.world.now).toISOString();
      await answer('POST /messages', { body: { id, text, at } });
      await until(s.world.now + 2 * MINUTE);
    },
    items: async () => (await changes('0')).items,
    memories: async () => (await answer<{ memories: IMemoryView[] }>('GET /memories')).memories,
    /** Everything the object keeps, as one text. */
    kept: () =>
      s.sql
        .all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .map(({ name }) => JSON.stringify(s.sql.all(`SELECT * FROM ${String(name)}`)))
        .join(),
  };
}
type TLife = ReturnType<typeof living>;

const shown = ({ who, cause, text, used, noted, cards = [] }: IItem) => ({
  who,
  cause,
  text,
  memories: [...(used ?? []), ...(noted ?? [])].map((memory) => memory.text),
  cards: cards.map((card) => (card.kind === 'entry' ? card.entry.title : card.kind)),
});

/** The steps of the day. Each can be followed by a restart, and what it leaves behind is the same. */
const DAY: ((life: TLife) => Promise<void>)[] = [
  async ({ answer }) => {
    const start = await answer<IStart>('GET /start');
    expect(start).toMatchObject({ messagesLeft: 100, entries: [], memories: [], more: false });
    expect(start.items.map(({ cause }) => cause)).toEqual(['first']);
  },
  (life) => life.say('message-told', said.told),
  async ({ answer }) => {
    await answer('PUT /devices', { body: deviceInput('laptop') });
  },
  (life) => life.say('message-morning', said.morning),
  (life) => life.until(EIGHT - 9 * MINUTE),
  (life) => life.until(EIGHT + MINUTE),
  async ({ answer, items }) => {
    const briefing = (await items()).find(({ cause }) => cause === 'briefing');
    await answer('POST /shown', { body: { pos: briefing?.pos } });
  },
  (life) => life.until(NINE + 5 * MINUTE),
];

async function live(life: TLife, after: () => void = () => undefined) {
  for (const step of DAY) {
    await step(life);
    after();
  }
  return (await life.items()).map(shown);
}

const whole = [
  {
    who: 'assistant',
    cause: 'first',
    text: expect.stringContaining('Desk'),
    memories: [],
    cards: [],
  },
  { who: 'person', cause: 'said', text: said.told, memories: [], cards: [] },
  {
    who: 'assistant',
    cause: 'answer',
    text: said.kept,
    memories: ['drinks no coffee'],
    cards: ['Tax papers'],
  },
  {
    who: 'assistant',
    cause: 'notice',
    text: expect.stringContaining('notifications'),
    memories: [],
    cards: ['push'],
  },
  { who: 'person', cause: 'said', text: said.morning, memories: [], cards: [] },
  { who: 'assistant', cause: 'answer', text: said.set, memories: [], cards: [] },
  {
    who: 'assistant',
    cause: 'briefing',
    text: said.briefing,
    memories: ['drinks no coffee'],
    cards: [],
  },
  {
    who: 'assistant',
    cause: 'reminder',
    text: 'Your reminder for 9 a.m.: Tax papers.',
    memories: [],
    cards: ['Tax papers'],
  },
];

describe('the first day of a person', () => {
  it('is told, kept, prepared and spoken of at its time', async () => {
    const life = living();
    expect(await live(life)).toEqual(whole);
    const { world, platform, sql } = life.s;
    expect(world.pushed.map(({ message }) => message.title)).toEqual([
      // The second answer: no page of theirs was open, and by then there was a browser to tell.
      'Desk',
      'Desk · 8 a.m.',
      'Desk · 9 a.m.',
    ]);
    // Nobody reported the reminder as shown.
    expect(world.mailed).toHaveLength(1);
    expect(world.mailed[0]?.text).toContain('Tax papers');
    expect(platform.runs.size).toBe(0);
    expect(world.settled).toHaveLength(3);
    expect(sql.all('SELECT * FROM drops')).toEqual([]);
    expect(world.logs).toEqual([]);
  });

  it('is the same day when the object begins anew after each step', async () => {
    const life = living();
    expect(await live(life, () => life.s.restart())).toEqual(whole);
    expect(life.s.world.settled).toHaveLength(3);
  });

  it('is the same day wherever the object is lost, before and after what it asked has arrived', async () => {
    const calm = living();
    await live(calm);
    const { calls } = calm.losing;
    expect(new Set(calls.map((call) => call.split(' ')[0]))).toEqual(
      new Set(['reserve', 'PUT', 'POST', 'settle', 'DELETE', 'push', 'mail']),
    );
    for (const [index, call] of calls.entries())
      for (const arrived of [false, true]) {
        const life = living();
        life.loseAt(index, arrived);
        const where = `${index} ${call}, ${arrived ? 'arrived' : 'not arrived'}`;
        expect(await live(life), where).toEqual(whole);
        expect(life.losses(), where).toBe(1);
        await life.until(NINE + 60 * MINUTE);
        expect(life.s.platform.runs.size, where).toBe(0);
        expect(await life.memories(), where).toHaveLength(1);
        expect(new Set(life.s.world.settled.map(({ run }) => run)).size, where).toBe(3);
      }
  });
});

describe('a wish of which the model only says that it is done', () => {
  it('stands on the agenda after all, and is told at its time', async () => {
    const life = living();
    const { s } = life;
    const wish = 'Tax papers tomorrow at nine, please.';
    const entry = { kind: 'remind', title: 'Tax papers', date: '2026-12-20', time: '09:00' };
    let runs = 0;
    s.platform.state.script = () =>
      (runs += 1) === 1
        ? [{ output: 'It is on your agenda for Sunday at 9 a.m.' }]
        : [{ calls: [{ name: 'add_entry', arguments: entry }] }, { output: 'Saved for Sunday.' }];
    await life.say('message-wish', wish);
    s.restart();
    const answers = (await life.items()).filter(({ cause }) => cause === 'answer');
    expect(answers.map(({ text, cards }) => [text, cards?.length])).toEqual([
      ['Saved for Sunday.', 1],
    ]);
    expect(runs).toBe(2);
    await life.until(NINE);
    expect((await life.items()).at(-1)).toMatchObject({ cause: 'reminder' });
    const read = s.ports.thread.history({ entries: 9, chars: 9_000, eachChars: 900 });
    expect(read.at(-1)).toMatchObject({ text: expect.stringContaining('Tax'), report: true });
    expect(life.kept()).not.toContain('It is on your agenda');
  });
});

describe('several looks for the same minute', () => {
  it('are made one after another and all told, also when the first takes past their time', async () => {
    const life = living();
    const { s, answer } = life;
    const names = ['Insurance', 'Weather', 'Trains'];
    for (const title of names)
      await answer('POST /agenda', {
        body: { kind: 'look', title, date: '2026-12-20', time: '09:00' },
      });
    let begun = 0;
    s.platform.state.script = ({ input }) =>
      (begun += 1) === 1
        ? [{ pause: true }, { output: `Found: ${input}` }]
        : [{ output: `Found: ${input}` }];
    await life.until(NINE + 5 * MINUTE);
    expect(begun).toBe(1);
    expect((await life.items()).filter(({ cause }) => cause === 'look')).toEqual([]);
    s.platform.resume([...s.platform.runs.keys()][0] ?? '');
    await life.until(NINE + 7 * MINUTE);
    const told = (await life.items()).filter(({ cause }) => cause === 'look');
    expect(told.map(({ text }) => text).sort()).toEqual(
      names.map((name) => `Found: ${name}`).sort(),
    );
    expect(s.ports.agenda.open(9)).toEqual([]);
    expect(s.world.logs).toEqual([]);
  });
});

describe('an answer that arrives when the page was just closed', () => {
  it('is told by a notification, and is not when a page goes on to read it', async () => {
    for (const isClosed of [true, false]) {
      const life = living();
      const { s, answer } = life;
      await answer('PUT /devices', { body: deviceInput('laptop') });
      const read = (after: number, wait: string) =>
        answer<{ rev: number; items: IItem[] }>('GET /changes', {
          query: { after: String(after), wait, looking: '1' },
        });
      s.platform.state.script = () => [{ pause: true }, { output: 'Here it is.' }];
      const at = new Date(s.world.now).toISOString();
      await answer('POST /messages', { body: { id: 'message-1', text: 'Hello', at } });
      await s.calm();
      await read(0, '0');
      const [run] = s.platform.runs.values();
      s.platform.resume(run?.id ?? '');
      await life.until(s.world.now + 2_000);
      if (!isClosed) expect((await read(0, '0')).items.at(-1)?.text).toBe('Here it is.');
      await life.until(s.world.now + MINUTE);
      expect(s.world.pushed.map(({ message }) => message.body)).toEqual(
        isClosed ? ['Here it is.'] : [],
      );
    }
  });
});

describe('a memory that is deleted with its words', () => {
  it('takes the briefing that rests on it along, and nothing that is kept speaks of it', async () => {
    const life = living();
    await live(life);
    const [memory] = await life.memories();
    expect(life.kept()).toContain('coffee');
    const route = `/memories/${memory?.id}`;
    const { items } = await life.answer<{ items: IItem[] }>(`GET ${route}/words`);
    expect(items.map(({ text }) => text)).toEqual([said.told, said.kept, said.briefing]);
    expect(await life.answer(`DELETE ${route}`, { query: { words: '1' } })).toEqual({ removed: 3 });
    life.s.restart();
    expect(life.kept()).not.toContain('coffee');
    expect((await life.items()).filter(({ who }) => who === 'gone')).toHaveLength(3);
    expect(life.s.ports.agenda.open(9).map(({ title }) => title)).toContain('Tax papers');
  });

  it('before eight leaves the list of the app in place of what was prepared', async () => {
    const life = living();
    for (const step of DAY.slice(0, 5)) await step(life);
    expect(life.kept()).toContain('instead of coffee');
    const [memory] = await life.memories();
    await life.answer(`DELETE /memories/${memory?.id}`, { query: { words: '1' } });
    await life.until(EIGHT);
    const last = (await life.items()).at(-1);
    expect(last).toMatchObject({ cause: 'briefing', text: expect.stringContaining('Tax papers') });
    expect(life.kept()).not.toContain('coffee');
  });

  it('with all others leaves nothing of the day before to be read again, the next briefing included', async () => {
    const life = living();
    for (const step of DAY.slice(0, 5)) await step(life);
    await life.answer('DELETE /memories', { body: { confirm: true } });
    await life.until(EIGHT);
    const read = life.s.ports.thread.history({ entries: 40, chars: 9_000, eachChars: 900 });
    expect(read.map(({ text }) => text).join()).not.toContain('coffee');
    expect((await life.items()).map(({ text }) => text)).toContain(said.told);
  });
});
