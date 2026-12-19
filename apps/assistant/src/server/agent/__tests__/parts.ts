/** Stand-ins for the parts a run is made of, so that the agent's own words can be tried without them. */
import { stage } from '../../__tests__/stage';
import type { IEntryView, INamedMemory } from '../../../shared/contract';
import { createAgent } from '..';
import { refuse, type ITool } from '../../person/feature';
import type { IHistoryEntry, IPorts } from '../../person/ports';

export function tool(name: string, rest: Partial<ITool> = {}): ITool {
  return {
    name,
    description: `Does ${name}.`,
    parameters: { type: 'object', properties: {} },
    doing: 'planning',
    run: () => ({ output: `${name} done` }),
    ...rest,
  };
}

const refsOf = (args: Record<string, unknown>) => args['refs'] as string[];
const refsSchema = {
  type: 'object',
  properties: { refs: { type: 'array', items: { type: 'string' } }, done: { type: 'boolean' } },
  required: ['refs'],
};

export interface IKeptParts {
  entries?: IEntryView[];
  memories?: INamedMemory[];
  memoriesInAll?: number;
  names?: string[];
  history?: IHistoryEntry[];
  waiting?: number;
  tools?: readonly ITool[];
}

/** A person whose agenda, memory and conversation are what the test says. */
export function agentStage(kept: IKeptParts = {}) {
  const s = stage();
  const proposed: unknown[] = [];
  const state = { fail: false };
  const ran: { name: string; args: Record<string, unknown>; call: string }[] = [];
  const { entries = [], memories = [], history = [] } = kept;
  const ports = {
    ...s.ports,
    agenda: {
      ...s.ports.agenda,
      open: (limit: number) => entries.filter(({ state }) => state === 'open').slice(0, limit),
      between: (from: string, to: string) =>
        entries.filter(({ date }) => date !== undefined && date >= from && date <= to),
    },
    memory: {
      ...s.ports.memory,
      forRun: () => memories,
      views: () =>
        Array.from({ length: kept.memoriesInAll ?? memories.length }, () => ({
          about: 'me',
        })) as never,
      names: () => kept.names ?? [],
    },
    thread: { ...s.ports.thread, history: () => history },
    actions: {
      ...s.ports.actions,
      waiting: () => kept.waiting ?? 0,
      proposeMany: (many: unknown) => `card-${proposed.push(many)}`,
    },
  } satisfies IPorts;
  const noting = (name: string, rest: Partial<ITool> = {}) =>
    tool(name, {
      ...rest,
      run: (args, { call }) => {
        if (state.fail) return { output: 'no', isError: true };
        ran.push({ name, args, call });
        return { output: `${name} done`, entries: [`${name}-1`] };
      },
    });
  const tools: readonly ITool[] = kept.tools ?? [
    noting('add_entry', {
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['remind', 'todo'] },
          title: { type: 'string' },
          leadMinutes: { type: 'integer', minimum: 0, maximum: 60 },
          repeat: {
            anyOf: [
              {
                type: 'object',
                properties: {
                  every: { type: 'string', enum: ['day', 'week'] },
                  days: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 7 } },
                },
                required: ['every'],
              },
              { type: 'null' },
            ],
          },
        },
        required: ['kind', 'title'],
      },
    }),
    noting('remove_entries', {
      ownWishOnly: true,
      parameters: refsSchema,
      many: (args, { refs }) => ({
        what: 'entries',
        does: 'remove',
        ids: refsOf(args).flatMap((ref) => refs.id('e', ref) ?? []),
      }),
    }),
    noting('change_entries', {
      ownWishOnly: true,
      parameters: refsSchema,
      many: (args, { refs }) => ({
        what: 'entries',
        does: 'change',
        ids: refsOf(args).flatMap((ref) => refs.id('e', ref) ?? []),
        change: { done: args['done'] },
      }),
    }),
    tool('break_down', {
      run: () => {
        s.sql.run("UPDATE profile SET call_me = 'half done'");
        throw new TypeError('a private word');
      },
    }),
    tool('say_full', { run: () => refuse('full') }),
    noting('recall', {
      doing: 'recalling',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    }),
  ];
  const { port } = createAgent(s.core, ports, s.host, () => tools);
  const context = { run: 'run-1', turn: 'turn-1', startedAt: s.world.now, web: false };
  return { s, state, agent: port, ports, proposed, ran, tools, context };
}
