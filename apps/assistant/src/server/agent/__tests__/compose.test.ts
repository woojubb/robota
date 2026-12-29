import { estimateTokens, type IAgentBuiltins } from '@robota-sdk/agent-platform-robota/contract';
import { describe, expect, it } from 'vitest';

import type { IEntryView } from '../../../shared/contract';
import agentKo from '../../messages/agent/ko.json';
import ko from '../../messages/thread/ko.json';
import weeks from '../__fixtures__/calendar.json';
import { agentStage, tool } from './parts';
import { stage } from '../../__tests__/stage';

const entry = (id: string, rest: Partial<IEntryView> = {}): IEntryView => ({
  id,
  kind: 'remind',
  title: `title of ${id}`,
  state: 'open',
  updatedAt: '2026-12-19T00:00:00Z',
  ...rest,
});
const yoga = entry('yoga', {
  kind: 'appointment',
  date: '2026-12-24',
  time: '19:00',
  at: '2026-12-24T10:00:00Z',
  speaksAt: '2026-12-24T09:00:00Z',
  repeat: { every: 'week', days: [4] },
  leadMinutes: 60,
});
interface IRequest {
  instructions: string;
  input: string;
  history?: { role: string; content: string }[];
  tools: { name: string }[];
  web?: {
    searches: number;
    pages: number;
    browser?: boolean;
    browserVision?: boolean;
    compareClick?: boolean;
    withhold: string[];
  };
  builtins?: IAgentBuiltins;
  maxModelCalls: number;
  maxOutputTokens: number;
}
const ask = (kept: Parameters<typeof agentStage>[0] = {}, searches = 5, words = 'Hello.') => {
  const { agent } = agentStage(kept);
  const composed = agent.compose({ words, searches });
  return { ...composed, request: composed.request as unknown as IRequest, agent };
};
const own = (
  kind: 'look' | 'briefing',
  kept: Parameters<typeof agentStage>[0] = {},
  searches = 5,
) => {
  const work = { occurrence: 'o1', kind, title: 'Compare three insurers' };
  const tellAt = Date.parse('2026-12-19T23:00:00Z');
  const { agent } = agentStage(kept);
  return agent.compose({ words: '', own: { ...work, tellAt }, searches })
    .request as unknown as IRequest;
};

describe('what a run is told', () => {
  it('says of which entries the person has been told, so that they are not promised again', () => {
    const at = '2026-12-19T00:30:00Z';
    const { instructions } = ask({
      entries: [
        entry('gas', { at }),
        entry('tax', { at, speaksAt: at }),
        entry('dentist', { kind: 'appointment', at, leadMinutes: 60 }),
        entry('bedding', { kind: 'todo', date: '2026-12-19' }),
      ],
    }).request;
    const lines = Object.fromEntries(
      ['gas', 'tax', 'dentist', 'bedding'].map((id) => [
        id,
        instructions.split('\n').find((line) => line.endsWith(`"title of ${id}"`)),
      ]),
    );
    for (const id of ['gas', 'dentist'])
      expect(lines[id]).toContain('you will not remind them of it again');
    for (const id of ['tax', 'bedding']) expect(lines[id]).not.toContain('you ');
  });

  it('holds the rules, the way of speaking, the person, their entries and memories, the calendar, the clock, and last that only a tool does anything', () => {
    const { request, refs, agent } = ask({
      entries: [
        entry('tax', { date: '2026-12-20', time: '09:00' }),
        yoga,
        entry('bedding', { kind: 'todo' }),
      ],
      memories: [{ id: 'coffee', text: 'drinks no coffee' }],
    });
    const text = request.instructions;
    const order = [
      'Rules',
      'How you speak',
      'The person',
      'e1: 2026-12-20 Sun 09:00, remind: "title of tax"',
      'e2: 2026-12-24 Thu 19:00, appointment, every week (Thu), told 60 min before: "title of yoga"',
      'e3: no date, todo: "title of bedding"',
      'm1: "drinks no coffee"',
      'Calendar',
      ...Object.entries(weeks.saturday).map(([label, date]) => `${label} = ${date}`),
    ].map((part) => text.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((one, other) => one - other));
    const [clock, last] = text.split('\n\n').slice(-2);
    expect(clock).toBe('Now it is 2026-12-19 Sat 09:41 (Asia/Seoul).');
    expect(last).toContain('only by a tool call in this run');
    const later = agent.compose({
      words: 'In an hour, please.',
      at: Date.parse('2026-12-18T23:40:00Z'),
      searches: 0,
    });
    expect(String(later.request['instructions'])).toMatch(
      /Now it is 2026-12-19 Sat 09:41 \(Asia\/Seoul\)\. They wrote .* 2026-12-19 Sat 08:40: what it says/u,
    );
    const again = agent.refs(refs);
    expect([again.id('e', 'e2'), again.id('m', '[m1]'), again.id('m', 'e1')]).toEqual([
      'yoga',
      'coffee',
      undefined,
    ]);
  });

  it.each(weeks.named)('tells the date of a day that is named: $say', ({ say, days }) => {
    const { instructions } = ask({}, 5, say).request;
    const line = instructions.split('\n').find((one) => one.startsWith('In their message')) ?? '';
    const told = [...line.matchAll(/"([^"]+)"[^"]*?(\d{4}-\d\d-\d\d)/gu)].map(([, name, date]) => [
      name,
      date,
    ]);
    expect(Object.fromEntries(told)).toEqual(days);
    const [name = '', date = ''] = weeks.over;
    expect(line.includes('has passed')).toBe(say.includes(name));
    // A day that is over stands nowhere else, where it would be taken for the next one of its name.
    expect(instructions.split('In their message')[0]).not.toContain(`= ${date}`);
  });

  it('names the days from when the words were written, and begins a week on Monday', () => {
    const { agent, s } = agentStage();
    const told = (at?: number) =>
      String(
        agent.compose({ words: weeks.named[0]?.say ?? '', at, searches: 0 } as never).request[
          'instructions'
        ],
      );
    s.world.now = Date.parse('2026-12-20T15:30:00Z');
    expect(told()).toContain('is 2027-01-05');
    expect(told(Date.parse('2026-12-20T14:30:00Z'))).toContain('is 2026-12-29');
    s.world.now = Date.parse('2026-12-20T01:00:00Z');
    for (const [label, date] of Object.entries(weeks.sunday)) {
      expect(told()).toContain(label);
      expect(told()).toContain(`= ${date}`);
    }
  });

  it('says when there is more on the agenda or in memory than it shows', () => {
    const entries = Array.from({ length: 41 }, (_, at) => entry(`e${at}`));
    const memories = [{ id: 'coffee', text: 'drinks no coffee' }];
    const text = ask({ entries, memories, memoriesInAll: 2 }).request.instructions;
    expect(text).toContain('There is more on the agenda');
    expect(text).toContain('You remember more');
    const all = ask({ entries: entries.slice(1), memories }).request.instructions;
    expect(all).not.toContain('There is more on the agenda');
    expect(all).not.toContain('You remember more');
  });

  it('speaks the way and the language the person chose', async () => {
    const s = stage();
    const speech = () =>
      String(s.ports.agent.compose({ words: 'Hi', searches: 0 }).request['instructions']);
    const polite = speech();
    await s.request('PATCH /profile', { body: { speech: 'casual', callMe: 'Jiwoo' } });
    const casual = speech();
    await s.request('PATCH /profile', { body: { locale: 'en' } });
    const english = speech();
    expect(new Set([polite, casual, english]).size).toBe(3);
    expect(casual).toContain('They want to be called "Jiwoo".');
    for (const way of ['polite', 'casual'] as const) {
      const chosen = way === 'polite' ? polite : casual;
      const guidance = agentKo.speech[way].rules.at(-2) ?? '';
      const goodNews = agentKo.speech[way].examples.at(-2) ?? { they: '', you: '' };
      expect(guidance).not.toBe('');
      expect(goodNews.they).not.toBe('');
      expect(chosen).toContain(`- ${guidance}`);
      expect(chosen).toContain(`They: ${goodNews.they}\nYou: ${goodNews.you}`);
      expect(goodNews.you).not.toContain('!');
    }
    expect(english).toContain('They read English.');
    expect(english).not.toContain(agentKo.speech.casual.examples.at(-2)?.they);
  });

  it('looks up at most twice, keeps names and the address from leaving, and has no web without searches', () => {
    const { request, searches } = ask({ names: ['Minsu', 'Minsu', ' ', 'x'.repeat(90)] });
    expect(searches).toBe(2);
    expect(request.web).toEqual({
      searches: 2,
      pages: 2,
      browser: true,
      withhold: ['jiwoo@example.com', 'Minsu', 'x'.repeat(64)],
    });
    const none = ask({}, 0);
    expect(none.searches).toBe(0);
    expect(none.request.web).toBeUndefined();
    expect(none.request.instructions).toContain('searches for today are used up');
    expect(ask({}, 1).request.web?.searches).toBe(1);
  });

  it('offers model-directed visual clicks for natural visual requests only on direct turns', () => {
    for (const input of [
      'Click the blue button on https://example.org/',
      'Read the screenshot of this page',
      'https://example.org/ \ud654\uba74\uc744 \ubcf4\uace0 \ubc84\ud2bc\uc744 \ub20c\ub7ec\uc918',
      '\uba54\ub274\ub97c \ud074\ub9ad\ud574\uc918',
    ]) {
      const req = ask({}, 1, input).request;
      expect(req.web).toMatchObject({ browser: true, browserVision: true, compareClick: true });
      expect(req.instructions).toContain('browser_click');
    }
    for (const req of [
      ask({}, 1, 'Find the opening hours').request,
      ask({}, 1, 'Read https://example.org/click').request,
      ask({}, 1, 'Do not share screenshots').request,
      ask({}, 1, 'Click without sending images').request,
      ask({}, 1, '@calendar click today').request,
      ask({}, 0, 'Click a button').request,
      own('look'),
      own('briefing'),
    ]) {
      expect(req.web?.browserVision).toBeUndefined();
      expect(req.web?.compareClick).toBeUndefined();
      expect(req.instructions).not.toContain('browser_click');
    }
  });

  it('requires visible evidence before reporting the result of a click', () => {
    const { instructions } = ask({}, 1, 'Click the blue button on https://example.org/').request;
    expect(instructions).toContain('compare the before and after screenshots');
    expect(instructions).toContain('Report only visible facts');
    expect(instructions).toContain('Never infer success from a click alone');
  });

  it('offers browser views only to direct conversations with available web access', () => {
    const chat = ask({}, 1, 'Show me the page at https://museum.example/').request;
    expect(chat.web?.browser).toBe(true);
    for (const name of ['browser_open', 'browser_follow', 'browser_scroll', 'browser_search'])
      expect(chat.instructions).toContain(name);
    expect(chat.instructions).toContain('Never ask for passwords');
    expect(chat.instructions).toContain('Continue in my browser');
    expect(chat.instructions).toContain('public HTTPS address in an unsent draft');
    expect(chat.instructions).toContain('Remote control');
    expect(chat.instructions).toContain('Start AI');
    expect(chat.instructions).toContain('Take over');
    expect(chat.instructions).toContain('Ask AI about this screen');
    expect(chat.instructions).toContain('one chosen screenshot');
    for (const other of [
      ask({}, 0).request,
      ask({}, 1, '@calendar check today').request,
      own('look'),
      own('briefing'),
    ]) {
      expect(other.web?.browser).toBeUndefined();
      expect(other.instructions).not.toContain('browser_open');
      expect(other.instructions).not.toContain('Remote control');
    }
  });

  it('guides ordinary questions and follow-ups only when a public lookup is available', () => {
    const chat = ask({}, 1, 'What time does the museum close today?').request;
    expect(chat.instructions).toContain('use web_search even when they did not ask you to search');
    expect(chat.instructions).toContain('respect a request to stay offline');
    expect(chat.instructions).toContain('read_page');
    expect(chat.instructions).not.toContain('Only for forecast requests');
    for (const other of [
      ask({}, 0).request,
      ask({}, 1, '@calendar check today').request,
      own('briefing'),
    ]) {
      expect(other.instructions).not.toContain('use web_search even when');
    }
  });

  it('shares the search allowance with forecasts and keeps the daily reading on the profile clock', () => {
    const { agent } = stage({ zone: 'America/Vancouver' }).ports;
    const request = (searches: number) =>
      agent.compose({ words: 'Weather and fortune today?', searches }).request;
    const reading = { dailyFortune: true, timeZone: 'America/Vancouver' };
    expect(request(1).builtins).toEqual({ ...reading, weather: true });
    expect(request(1).web?.searches).toBe(1);
    expect(request(0).builtins).toEqual(reading);
    expect(request(0).web).toBeUndefined();
    expect(request(0).instructions).not.toContain('weather_forecast');
    expect(request(0).instructions).toContain('daily_fortune');
  });

  it('keeps daily tools out of a turn directed to an external service', () => {
    const { request } = ask({}, 2, '@calendar check today');
    expect(request.builtins).toBeUndefined();
    expect(request.instructions).not.toContain('daily_fortune');
    expect(request.instructions).not.toContain('weather_forecast');
  });

  it('asks for an unstated reminder time while preserving time-free to-dos', () => {
    const { instructions, tools } = ask().request as unknown as {
      instructions: string;
      tools: { name: string; description: string }[];
    };
    const add = tools.find(({ name }) => name === 'add_entry')?.description ?? '';
    expect(instructions).toContain(
      'A request to tell or remind them later is a reminder, not a to-do.',
    );
    expect(instructions).toContain('A date alone does not give an hour.');
    expect(instructions).toContain('ask what time and do not add that entry yet');
    expect(instructions).toContain(
      'When they say they need to do a task themselves, save it as a to-do',
    );
    expect(instructions).toContain('that to-do may have no time');
    expect(add).toContain('Does add_entry.');
    expect(add).toContain('a few words');
    expect(add).toContain('do not call add_entry for that reminder');
    expect(add).toContain('never pick a default hour or turn it into a to-do');
    expect(add).toContain('When they say they need to do a task themselves, save a to-do');
    expect(add).toContain(
      'even without an explicit request to record it; that to-do may have no time.',
    );
    expect(add).toContain('you cannot');
  });

  it('offers the tool that takes a query first', () => {
    expect(ask().request.tools.map(({ name }) => name)[0]).toBe('recall');
  });

  it('refuses unknown fields for changes and ignores them for lookups', () => {
    const tools = stage().ports.agent.compose({ words: 'Hi', searches: 0 }).request['tools'] as {
      name: string;
      parameters: Record<string, unknown>;
    }[];
    const recall = tools.find(({ name }) => name === 'recall')?.parameters;
    const list = tools.find(({ name }) => name === 'list_entries')?.parameters;
    const preference = tools.find(({ name }) => name === 'set_preference')?.parameters;
    const quiet = (preference?.['properties'] as Record<string, Record<string, unknown>>)?.[
      'quiet'
    ];
    expect(recall?.['additionalProperties']).toBe(true);
    expect(list?.['additionalProperties']).toBe(true);
    expect(preference?.['additionalProperties']).toBe(false);
    expect(quiet?.['additionalProperties']).toBe(false);
  });

  it('hands over what was said before with the time of everything that did not follow at once', () => {
    const at = (time: string) => Date.parse(`2026-12-19T${time}:00Z`);
    const { request } = ask({
      history: [
        { role: 'assistant', text: 'Good morning.', at: at('00:00') },
        { role: 'user', text: 'Dentist at 3', at: at('00:10') },
        { role: 'assistant', text: 'Saved.', at: at('00:11') },
        { role: 'assistant', text: 'Dentist in an hour.', at: at('05:00') },
        { role: 'user', text: ' ', at: at('05:01') },
      ],
    });
    expect(request.history).toEqual([
      { role: 'assistant', content: '[2026-12-19 Sat 09:00] Good morning.' },
      { role: 'user', content: '[2026-12-19 Sat 09:10] Dentist at 3' },
      { role: 'assistant', content: 'Saved.' },
      { role: 'assistant', content: '[2026-12-19 Sat 14:00] Dentist in an hour.' },
    ]);
  });

  it('marks what the app itself reported, which is true, and hands the opening question over only once', () => {
    const at = (time: string) => Date.parse(`2026-12-19T${time}:00Z`);
    const first = { role: 'assistant' as const, text: ko.first, at: at('00:00') };
    const sent = { role: 'assistant' as const, text: 'The mail was sent.', at: at('00:12') };
    const asked = { role: 'user' as const, text: 'Write to Minsu', at: at('00:11') };
    const said = (history: Parameters<typeof agentStage>[0]) =>
      ask(history).request.history?.map(({ content }) => content);
    expect(said({ history: [first] })).toEqual([`[2026-12-19 Sat 09:00] ${ko.first}`]);
    expect(said({ history: [first, asked, { ...sent, report: true }] })).toEqual([
      '[2026-12-19 Sat 09:11] Write to Minsu',
      '[2026-12-19 Sat 09:12, report of the app] The mail was sent.',
    ]);
  });

  it('tells of an answer that said it did what it had not done', () => {
    const { agent } = agentStage();
    const told = (undone?: string) =>
      String(
        agent.compose({ words: 'Hi', searches: 0, ...(undone ? { undone } : {}) }).request[
          'instructions'
        ],
      );
    const [before, last] = told('Saved "it".\nGood.'.padEnd(5_000, 'x')).split('\n\n').slice(-2);
    expect(before).toContain('"Saved \\"it\\". Good.');
    expect(before).toContain('you had called no tool');
    expect(before?.length).toBeLessThan(1_200);
    expect(last).toContain('only by a tool call in this run');
    expect(told()).not.toContain('you had called no tool');
  });

  it('guesses its size over the calls it usually makes', () => {
    const { request, units } = ask();
    const once = estimateTokens(JSON.stringify(request));
    expect(units).toBeGreaterThan(once);
    expect(units).toBeLessThan(4 * once);
  });
});

describe("the assistant's own runs", () => {
  const changing = ['add_entry', 'remove_entries', 'change_entries'];

  it('look something up with the title as the task, and change nothing', () => {
    const request = own('look', { entries: [yoga] });
    expect(request.input).toBe('Compare three insurers');
    expect(request.web).toMatchObject({ searches: 2, pages: 2 });
    expect(request.builtins).toEqual({ dailyFortune: true, timeZone: 'Asia/Seoul', weather: true });
    expect(request.tools.map(({ name }) => name)).toEqual(['recall']);
    expect(request.instructions).toContain('2026-12-20 Sun 08:00: write as of then');
    for (const name of changing) expect(JSON.stringify(request.tools)).not.toContain(name);
  });

  it('say that they could not look when no search is left, and a briefing does not need to', () => {
    const told = 'If the task needs the web, say that you could not look this up today';
    expect(own('look', {}, 0).instructions).toContain(told);
    expect(own('look', {}, 0).web).toBeUndefined();
    expect(own('look', {}, 0).builtins).toEqual({ dailyFortune: true, timeZone: 'Asia/Seoul' });
    expect(own('look').instructions).not.toContain(told);
    expect(own('briefing', {}, 0).instructions).not.toContain('look this up today');
  });

  it("write a briefing from the day's entries and what waits, without the web", () => {
    const request = own('briefing', {
      entries: [
        entry('tax', { date: '2026-12-20', time: '09:00' }),
        entry('own', { kind: 'briefing', date: '2026-12-20', time: '08:00' }),
        entry('late', { date: '2026-12-21', time: '10:00' }),
        entry('bedding', { kind: 'todo' }),
      ],
      waiting: 2,
    });
    expect(request.input).toBe(
      [
        'The day: 2026-12-20 Sun',
        '- 09:00: "title of tax"',
        'The day after:',
        '- 10:00: "title of late"',
        'To do, without a date:',
        '- "title of bedding"',
        'Waiting for their decision on a card: 2',
      ].join('\n'),
    );
    expect(request.web).toBeUndefined();
    expect(request.builtins).toBeUndefined();
    expect(request.tools.map(({ name }) => name)).toEqual(['recall']);
    expect(request.instructions).not.toContain('used up');
    expect(own('briefing').input).toContain('Nothing is on the agenda that day.');
    // Told at eight: what was at seven has been told by then.
    const early = entry('early', {
      date: '2026-12-20',
      time: '07:00',
      at: '2026-12-19T22:00:00Z',
    });
    expect(own('briefing', { entries: [early] }).input).not.toContain('title of early');
    for (const kind of ['briefing', 'look'] as const)
      expect(own(kind).instructions).toContain('such as [m3]');
  });
});

describe('whatever the person has', () => {
  // A character of three bytes, as Korean has them.
  const wide = '\u3042';
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

  it('fits what the platform takes, and gives way in memories, entries and history only', () => {
    const { request } = ask(
      {
        entries: Array.from({ length: 300 }, (_, at) =>
          entry(`e${at}`, { title: wide.repeat(120) }),
        ),
        memories: Array.from({ length: 500 }, (_, at) => ({
          id: `m${at}`,
          text: `"${wide.repeat(298)}\\`,
        })),
        names: Array.from({ length: 300 }, (_, at) => `name ${at}`),
        history: Array.from({ length: 300 }, (_, at) => ({
          role: at % 2 ? ('assistant' as const) : ('user' as const),
          text: wide.repeat(2_000),
          at,
        })),
        tools: Array.from({ length: 12 }, (_, at) =>
          tool(`tool_${at}`, { description: 'x'.repeat(600) }),
        ),
      },
      5,
      wide.repeat(40_000),
    );
    const { instructions, history = [], input, web } = request;
    expect(instructions.length).toBeLessThanOrEqual(16_384);
    expect(instructions).toContain('e1: ');
    expect(instructions).toContain('m1: ');
    expect(instructions).toContain('your tools find the rest');
    expect(instructions).toContain('Never make up what you do not know');
    expect(instructions).toContain('(Asia/Seoul).');
    expect(instructions.endsWith(ask().request.instructions.split('\n\n').at(-1) ?? '')).toBe(true);
    expect(input.length).toBeLessThanOrEqual(32_768);
    expect(history.length).toBeGreaterThan(0);
    expect(history.length).toBeLessThanOrEqual(100);
    expect(history.reduce((sum, { content }) => sum + content.length, 0)).toBeLessThanOrEqual(
      32_768,
    );
    expect(web?.withhold.length).toBeLessThanOrEqual(600);
    expect(
      bytes({ capability: 'agent.run@1', endUserId: 'x'.repeat(64), request }),
    ).toBeLessThanOrEqual(128 * 1_024);
  });

  it('keeps the newest of what was said when not all of it fits', () => {
    const { request } = ask({
      history: Array.from({ length: 150 }, (_, at) => ({
        role: 'user' as const,
        text: `word ${at}`,
        at,
      })),
    });
    expect(request.history).toHaveLength(100);
    expect(request.history?.at(-1)?.content).toContain('word 149');
  });

  it('offers only tools the platform takes', () => {
    const s = stage();
    const { tools } = s.ports.agent.compose({ words: 'Hi', searches: 0 }).request as {
      tools: { name: string; description: string; parameters: { type?: string } }[];
    };
    expect(tools.length).toBeLessThanOrEqual(32);
    for (const { name, description, parameters } of tools) {
      expect(name).toMatch(/^(?!.*__)[A-Za-z][A-Za-z0-9_-]{0,63}$/u);
      expect(description.length).toBeLessThanOrEqual(1_024);
      expect(parameters.type).toBe('object');
      expect(JSON.stringify(parameters).length).toBeLessThanOrEqual(16_384);
    }
  });
});

it('an answer is read by the name the person goes by', async () => {
  const s = stage({ locale: 'en' });
  const { agent } = s.ports;
  await s.request('PATCH /profile', { body: { callMe: 'Jiwoo' } });
  const read = () => agent.read('Jiwoo, it is at 7 p.m.', agent.refs('{}')).text;
  expect(read()).toBe('It is at 7 p.m.');
  await s.request('PATCH /profile', { body: { callMe: '' } });
  expect(read()).toBe('Jiwoo, it is at 7 p.m.');
});
