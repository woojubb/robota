/** A conversation and short names that keep to what the ports promise, so that these tests need no other part. */
import type { IEntryView, IItem, TCause } from '../../../shared/contract';
import { stage, type IStageOptions } from '../../__tests__/stage';
import type { ICallContext, IRefs } from '../../person/feature';
import type { IHistoryEntry, IThread } from '../../person/ports';

interface ISaid {
  pos: number;
  who: IItem['who'];
  text: string;
  at: number;
  turn?: string;
  hushed: boolean;
}

export function conversation() {
  const items: ISaid[] = [];
  const refreshed: string[] = [];
  let broken = false;
  const view = ({ pos, who, text, at, turn }: ISaid): IItem => ({
    pos,
    id: `item-${pos}`,
    who,
    cause: (who === 'person' ? 'said' : 'answer') satisfies TCause,
    text,
    at: new Date(at).toISOString(),
    ...(turn ? { turn } : {}),
  });
  const readable = (): ISaid[] => items.filter(({ who, hushed }) => who !== 'gone' && !hushed);
  const said = ({ pos, who, text, at }: ISaid): IHistoryEntry & { pos: number } => ({
    pos,
    role: who === 'person' ? 'user' : 'assistant',
    text,
    at,
  });
  const port: Pick<IThread, 'item' | 'remove' | 'hush' | 'ofTurns' | 'refresh' | 'find'> = {
    item: (pos) => items.filter((item) => item.pos === pos && item.who !== 'gone').map(view)[0],
    remove(positions) {
      const going = items.filter(({ pos, who }) => who !== 'gone' && positions.includes(pos));
      for (const item of going) Object.assign(item, { who: 'gone', text: '' });
      return going.length;
    },
    hush(turns) {
      if (broken) {
        broken = false;
        throw new Error('the conversation is out of reach');
      }
      for (const item of items)
        if (turns === 'all' || (item.turn && turns.includes(item.turn))) item.hushed = true;
    },
    ofTurns: (turns) => items.filter(({ turn }) => turn && turns.includes(turn)).map(view),
    refresh: (_kind, id) => void refreshed.push(id),
    find: (words, limit) =>
      readable()
        .filter(({ text }) => words.some((word) => text.toLowerCase().includes(word)))
        .toReversed()
        .slice(0, limit)
        .map(said),
  };
  return {
    port,
    refreshed,
    say(who: 'person' | 'assistant', text: string, turn?: string, at = 0): void {
      items.push({
        pos: items.length + 1,
        who,
        text,
        at,
        hushed: false,
        ...(turn ? { turn } : {}),
      });
    },
    /** What a later run can still read, and what the person still sees. */
    read: () => readable().map(({ text }) => text),
    seen: () => items.filter(({ who }) => who !== 'gone').map(({ text }) => text),
    /** The next attempt to hide something fails. */
    breakDown(): void {
      broken = true;
    },
  };
}

export function refs(): IRefs {
  const ids: Record<'m' | 'e', string[]> = { m: [], e: [] };
  return {
    id: (kind, ref) => ids[kind][Number(String(ref).slice(1)) - 1],
    ref(kind, id) {
      const at = ids[kind].indexOf(id);
      return `${kind}${at >= 0 ? at + 1 : ids[kind].push(id)}`;
    },
  };
}

/** A person whose conversation and agenda a test writes, and the tools as a run calls them. */
export function remembering(options: IStageOptions & { entries?: IEntryView[] } = {}) {
  const talk = conversation();
  const s = stage(options);
  const join = () => {
    Object.assign(s.ports.thread, talk.port);
    s.ports.agenda.open = () => options.entries ?? [];
  };
  join();
  let calls = 0;
  const self = {
    ...s,
    talk,
    get ports() {
      return s.ports;
    },
    call: (over: Partial<ICallContext> = {}): ICallContext => ({
      run: 'run-1',
      turn: 'turn-1',
      startedAt: s.world.now,
      web: false,
      refs: refs(),
      ...over,
    }),
    tool(name: string) {
      const tool = s.person.features
        .flatMap(({ tools = [] }) => tools)
        .find((one) => one.name === name);
      if (!tool) throw new Error(`no tool ${name}`);
      return {
        ...tool,
        run: (args: Record<string, unknown>, call: ICallContext) =>
          s.core.change(() => tool.run(args, { ...call, call: `call-${(calls += 1)}` })),
      };
    },
    texts: () => s.ports.memory.views().map(({ text }) => text),
    /** Every row of every table, to look for what must not be there. */
    tables: (): string =>
      JSON.stringify(
        s.sql
          .all("SELECT name FROM sqlite_master WHERE type = 'table'")
          .map(({ name }) => s.sql.all(`SELECT * FROM ${String(name)}`)),
      ),
  };
  return self;
}

export const entry = (id: string, title: string): IEntryView => ({
  id,
  kind: 'appointment',
  title,
  date: '2026-12-21',
  time: '15:00',
  state: 'open',
  updatedAt: '2026-12-19T00:00:00.000Z',
});
