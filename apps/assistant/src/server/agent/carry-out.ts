/** Carries out the tool calls of one reply, each at most once and none that the person has to decide first. */
import { cut, errorKind } from '@robota-sdk/service-kit';

import { LIMITS, type TErrorCode } from '../../shared/contract';
import type { ICore } from '../person/core';
import {
  Refusal,
  type ICallContext,
  type IManyChange,
  type ITool,
  type IToolOutcome,
} from '../person/feature';
import type { IAgent, ICarriedOut, IHost, IPorts } from '../person/ports';
import { checkArguments } from './arguments';
import { changedIn } from './refs';

/** The longest one result may be, so that the results of a whole reply fit one answer to the platform. */
const OUTPUT_CHARS = 8_000;

const AFTER_WEB =
  'Not done: you have read from the web in this run, so nothing that was there before is changed. Say what you would change and let them answer.';
const FAILED =
  'Not done: this did not work, and nothing was changed. Say so; do not say that it was done.';
/** What a refusal means to the model, and what it can do next. */
const REFUSED: Partial<Record<TErrorCode, string>> = {
  invalid: 'Not done: a value is not valid. Put it right and call once more, or ask them.',
  not_found: 'Not done: there is no such thing any more.',
  past: 'Not done: that time has passed. Compare it with the clock, and ask them when you are not sure.',
  full: 'Not done: there are as many as there may be. Tell them that something has to go first.',
  conflict: 'Not done: it was changed or decided elsewhere in the meantime.',
  person_daily_limit:
    'Not done: they have reached the limit of today for this. It works again tomorrow.',
  service_daily_limit:
    'Not done: the service has reached its limit of today for this. It works again tomorrow.',
};

type TCall = Parameters<IAgent['carryOut']>[0][number];
interface IPlanned {
  call: TCall;
  /** Already answered: it is not carried out. */
  outcome?: IToolOutcome;
  tool?: ITool;
  args?: Record<string, unknown>;
  many?: IManyChange;
}

const wrong = (output: string): IToolOutcome => ({ output, isError: true });

const asResult = (id: string, outcome: IToolOutcome): ICarriedOut => ({
  toolCallId: id,
  output: cut(outcome.output, OUTPUT_CHARS),
  ...(outcome.isError ? { isError: true as const } : {}),
  entries: outcome.entries ?? [],
  memories: outcome.memories ?? [],
  actions: outcome.actions ?? [],
});

/** Changes of the same kind go on one card; which ids they name does not matter. */
const cardOf = ({ what, does, change }: IManyChange): string =>
  JSON.stringify([what, does, change ?? null]);

export function createCarryOut(
  core: ICore,
  ports: IPorts,
  host: IHost,
  tools: () => readonly ITool[],
): IAgent['carryOut'] {
  /** What a tool throws becomes an error the model reads; the log learns which tool it was and no more. */
  function guarded<T>(tool: ITool, work: () => T): T | IToolOutcome {
    try {
      return work();
    } catch (error) {
      host.log('failed', { what: `tool ${tool.name}`, kind: errorKind(error) });
      return wrong((error instanceof Refusal && REFUSED[error.code]) || FAILED);
    }
  }
  /** In a step of its own, so that what a tool began before it failed is taken back alone. */
  const attempt = (tool: ITool, work: () => IToolOutcome): IToolOutcome =>
    guarded(tool, () => core.change(work));

  function plan(call: TCall, context: ICallContext): IPlanned {
    const tool = tools().find(({ name }) => name === call.name);
    if (!tool) return { call, outcome: wrong('Not done: there is no such tool.') };
    if (tool.ownWishOnly && context.web) return { call, outcome: wrong(AFTER_WEB) };
    const checked = checkArguments(tool.parameters, call.arguments);
    if ('faults' in checked) {
      const faults = checked.faults.join('; ');
      return { call, outcome: wrong(`Not done: ${faults}. Put it right and call it again.`) };
    }
    const { args } = checked;
    const many = guarded(tool, () => tool.many?.(args, context));
    if (many && 'output' in many) return { call, outcome: many };
    return { call, tool, args, ...(many ? { many } : {}) };
  }

  return (calls, context) => {
    const planned = calls.map((call) => plan(call, context));
    const changes = planned.flatMap(({ many }) => (many ? [many] : []));
    const namesOf = ({ what, ids }: IManyChange) =>
      ids.map((id) => context.refs.ref(what === 'entries' ? 'e' : 'm', id));
    // Counted over the whole run: two in each of five replies are as many as ten in one.
    const before = changedIn(context.refs);
    const isFirst = before.size === 0;
    const asks = new Set([...before, ...changes.flatMap(namesOf)]).size >= LIMITS.manyFrom;
    const cards = new Map<string, IToolOutcome>();

    /** What was changed, or waits on a card, counts from now on; what failed does not. */
    function counted(many: IManyChange | undefined, outcome: IToolOutcome): IToolOutcome {
      if (many && !outcome.isError) namesOf(many).forEach((name) => before.add(name));
      return outcome;
    }

    /** The first call of a kind puts all of them on the card; the others point to it. */
    function propose(tool: ITool, many: IManyChange): IToolOutcome {
      const card = cardOf(many);
      const there = cards.get(card);
      if (there) return { ...there, actions: [] };
      const ids = [
        ...new Set(changes.filter((one) => cardOf(one) === card).flatMap((one) => one.ids)),
      ];
      const outcome = attempt(tool, () => ({
        output: `Not done yet: ${ids.length} ${many.what} stand on a card, and it happens only when they approve it there. Say that the card is waiting; do not say that it was done.${isFirst ? '' : ' What you did earlier in this run stays done.'}`,
        actions: [ports.actions.proposeMany({ ...many, ids }, context)],
      }));
      cards.set(card, outcome);
      return outcome;
    }

    return planned.map(({ call, outcome, tool, args, many }) => {
      if (outcome || !tool || !args) return asResult(call.id, outcome ?? wrong(FAILED));
      const onCard = many && many.ids.length > 0 && asks;
      const result = onCard
        ? propose(tool, many)
        : attempt(tool, () => tool.run(args, { ...context, call: call.id }));
      return asResult(call.id, counted(many, result));
    });
  };
}
