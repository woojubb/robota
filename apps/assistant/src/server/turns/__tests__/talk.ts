/**
 * A conversation on the stage, with a stand-in for the agent's words that has one tool with an effect and
 * one without, and a world that can lose the object at any call it makes.
 */
import { createPlatform } from '@robota-sdk/service-kit';

import type { IItem, ITurnView } from '../../../shared/contract';
import { stage, type IStageOptions } from '../../__tests__/stage';
import type { IAgent, IOwnWork, IPorts, TOwnOutcome } from '../../person/ports';
import { createPlatformRuns } from '../../platform-runs';
import { createLosing } from './losing';

type TStage = ReturnType<typeof stage>;

export function talk(options: IStageOptions = {}) {
  let s: TStage;
  const losing = createLosing();
  const { through } = losing;
  const seen = {
    composed: [] as {
      words: string;
      at?: number;
      searches: number;
      own?: IOwnWork;
      undone?: string;
      history: string[];
    }[],
    /** Every call to the platform and to the service, as `METHOD path` or the name. */
    calls: losing.calls,
    bodies: [] as string[],
    contexts: [] as { web: boolean; startedAt: number }[],
    /** What the answer was read with: the addresses it may lead to. */
    known: [] as (readonly string[] | undefined)[],
    links: [] as [string[], string, string][],
    announced: [] as [number, string][],
    ended: [] as [string, TOwnOutcome][],
    looking: true,
    /** Words that make the stand-in say the answer promises something. */
    promise: 'I will tell you',
    /** The same for saying that something was done. */
    claim: 'It is saved',
    /** And for saying it in words that mean it only after a change was refused. */
    vague: 'It is gone',
  };

  const reach = {
    baseUrl: 'https://platform.test',
    key: 'key',
    pause: () => Promise.resolve(),
    fetch: ((input: URL, init: RequestInit) => {
      if (init.method === 'PUT') seen.bodies.push(String(init.body));
      return through(`${init.method} ${input.pathname.replace(/runs\/[^/]+/u, 'run')}`, () =>
        s.fetch(input, init),
      );
    }) as typeof fetch,
  };

  const agent: IAgent = {
    compose({ words, at, own, searches, undone }) {
      const history = s.ports.thread
        .history({ entries: 40, chars: 10_000, eachChars: 1_000 })
        .map(({ role, text }) => `${role}: ${text}`);
      seen.composed.push({
        words,
        at,
        searches,
        history,
        ...(own ? { own } : {}),
        ...(undone === undefined ? {} : { undone }),
      });
      const instructions = [new Date(s.world.now).toISOString(), undone ?? ''].join(' ').trim();
      const request = { input: words, instructions };
      return { request, refs: '{"kept":0}', units: 5_000, searches: Math.min(searches, 2) };
    },
    refs(kept) {
      const { kept: before } = JSON.parse(kept) as { kept: number };
      return {
        id: (_kind, ref) => String(ref),
        ref: (_kind, id) => id,
        keep: () => JSON.stringify({ kept: before + 1 }),
      };
    },
    carryOut(calls, context) {
      seen.contexts.push({ web: context.web, startedAt: context.startedAt });
      return calls.map(({ id, name, arguments: args }) => {
        const nothing = { entries: [], memories: [], actions: [] };
        if (args[name === 'recall' ? 'query' : 'title'] === undefined)
          return { toolCallId: id, output: 'Not complete.', isError: true, ...nothing };
        if (name === 'recall') return { toolCallId: id, output: 'Nothing found.', ...nothing };
        s.sql.run('INSERT INTO effects (title) VALUES (?)', String(args['title']));
        if (name === 'set_preference') return { toolCallId: id, output: 'Kept.', ...nothing };
        const made = `${name === 'remember' ? 'memory' : 'entry'}-${String(args['title'])}`;
        return {
          toolCallId: id,
          output: `Saved ${String(args['title'])}`,
          ...nothing,
          ...(name === 'remember' ? { memories: [made] } : { entries: [made] }),
        };
      });
    },
    doing: (tool) =>
      tool === 'recall' ? 'recalling' : tool === 'remember' ? 'noting' : 'planning',
    read(text, _refs, known) {
      seen.known.push(known);
      return {
        text: text.replace(/ ?\[m\d\]/gu, ''),
        used: [...text.matchAll(/\[(m\d)\]/gu)].map(([, ref]) => String(ref)),
      };
    },
    promises: (text) => text.includes(seen.promise),
    claims: (text, { refused }) =>
      [seen.promise, seen.claim, ...(refused ? [seen.vague] : [])].some((one) =>
        text.includes(one),
      ),
  };

  const ports = {
    agent,
    agenda: {
      card: (id: string) => ({ kind: 'entry', entry: { id } }),
      next: () => undefined,
      briefing: () => ({ on: false, at: '08:00' }),
      prepareAt: () => undefined,
    },
    memory: {
      named: (ids: string[]) => ids.map((id) => ({ id, text: `about ${id}` })),
      link: (ids: string[], turn: string, how: string) => void seen.links.push([ids, turn, how]),
    },
    delivery: {
      announce: (pos: number, urgency: string) => void seen.announced.push([pos, urgency]),
      looking: () => undefined,
      isLooking: () => seen.looking,
      devices: () => 0,
    },
    own: {
      ended: (work: IOwnWork, outcome: TOwnOutcome) =>
        void seen.ended.push([work.occurrence, outcome]),
    },
    ...options.ports,
  } as unknown as Partial<IPorts>;

  s = stage({
    ...options,
    ports,
    host: { platform: Object.assign(createPlatform(reach), createPlatformRuns(reach)) },
  });
  const { reserve, settle } = s.host.service;
  Object.assign(s.host.service, {
    reserve: (input: Parameters<typeof reserve>[0]) => through('reserve', () => reserve(input)),
    settle: (input: Parameters<typeof settle>[0]) => through('settle', () => settle(input)),
  });
  s.sql.run('CREATE TABLE effects (n INTEGER PRIMARY KEY, title TEXT NOT NULL)');

  let said = 0;
  const self = {
    s,
    seen,
    /** A message from the page; what comes of it goes on beside. */
    async post(text: string, id = `message-${(said += 1)}`) {
      return s.request('POST /messages', {
        body: { id, text, at: new Date(s.world.now).toISOString() },
      });
    },
    async say(text: string) {
      const answer = await self.post(text);
      await s.calm();
      return answer;
    },
    /** Says it, and loses the object at that call. */
    async sayAndLose(
      text: string,
      at: RegExp | ((call: string, index: number) => boolean),
      arrived: boolean,
    ) {
      const lost = losing.at(at instanceof RegExp ? (call) => at.test(call) : at, arrived);
      await self.post(text);
      await lost;
      s.restart();
    },
    later: (ms: number) => s.until(s.world.now + ms),
    changes: async (after = 0) =>
      (
        await s.request<{ rev: number; items: IItem[]; turn?: ITurnView }>('GET /changes', {
          query: { after: String(after), wait: '0', looking: '1' },
        })
      ).body,
    /** The conversation without its first words. */
    items: async () => (await self.changes()).items.filter(({ cause }) => cause !== 'first'),
    lines: async () => (await self.items()).map(({ who, text }) => `${who}: ${text}`),
    turn: () => s.ports.turns.view(),
    effects: () => s.sql.all('SELECT title FROM effects').map(({ title }) => title),
    rows: (table: string) => s.sql.all(`SELECT * FROM ${table}`),
    /** The only run there is on the platform. */
    run: () => {
      const run = [...s.platform.runs.values()].at(-1);
      if (!run) throw new Error('no run');
      return run;
    },
  };
  return self;
}

export const entry = (title: string) => ({ name: 'add_entry', arguments: { title } });
export const prefer = { name: 'set_preference', arguments: { title: 'casual' } };
export const recall = { name: 'recall', arguments: { query: 'x' } };
