/** The agenda in the hands of a model. What it reads back is what was stored, or why nothing was. */
import { LIMITS } from '../../shared/contract';
import type { ICore } from '../person/core';
import { Refusal, type ICallContext, type ITool, type IToolOutcome } from '../person/feature';
import type { IPorts } from '../person/ports';
import { namedMoment } from '../time/named';
import { isDate } from '../time/zone';
import type { TChanges } from './changes';
import { describe } from './describe';
import type { IEntry, TEntries } from './entries';
import type { TLists } from './lists';
import type { createOffer } from './offer';
import { EVERY, given, KINDS, Unfit, unfit } from './wish';

const MOST_LISTED = 50;
const fields = {
  title: {
    type: 'string',
    description: `What it is, short. At most ${LIMITS.titleChars} characters.`,
  },
  date: { type: 'string', description: 'YYYY-MM-DD' },
  time: { type: 'string', description: 'HH:MM, 24 hours' },
  leadMinutes: { type: 'integer', minimum: 0, maximum: LIMITS.leadMinutes },
};
const ONCE = 'once';
const repeat = {
  type: 'object',
  properties: {
    every: { type: 'string', enum: [...EVERY, ONCE] },
    days: {
      type: 'array',
      items: { type: 'integer', minimum: 1, maximum: 7 },
      description: 'For every: week. Monday is 1.',
    },
  },
  required: ['every'],
};
/** What a model means. It writes `null` for what it leaves out, so a repeat ends with a word of its own. */
function meant({ repeat: rhythm, ...args }: Record<string, unknown>): Record<string, unknown> {
  if (rhythm === undefined || rhythm === null) return args;
  const ends = (rhythm as { every?: unknown }).every === ONCE;
  return { ...args, repeat: ends ? null : rhythm };
}

const refs = { type: 'array', items: { type: 'string' }, description: 'Such as e7.' };

export function createTools(
  core: ICore,
  ports: IPorts,
  entries: TEntries,
  changes: TChanges,
  lists: TLists,
  offer: ReturnType<typeof createOffer>,
): ITool[] {
  const named = (args: Record<string, unknown>): string[] =>
    Array.isArray(args['refs']) ? args['refs'].map(String) : [];
  const idsOf = (args: Record<string, unknown>, call: ICallContext) =>
    named(args).flatMap((ref) => call.refs.id('e', ref) ?? []);

  /** What a change really would do, or nothing when it would be refused: that is never shown on a card. */
  function fitting(args: Record<string, unknown>): Record<string, unknown> | undefined {
    const done = typeof args['done'] === 'boolean' ? { done: args['done'] } : {};
    try {
      const change = { ...given(meant(args)), ...done };
      return Object.keys(change).length > 0 ? change : undefined;
    } catch (error) {
      if (error instanceof Refusal) return undefined;
      throw error;
    }
  }

  /** Every entry that is named, or a refusal that says which one there is not. */
  function found(args: Record<string, unknown>, call: ICallContext): IEntry[] {
    const asked = [...new Set(named(args))];
    if (asked.length === 0) unfit('refs is needed: which entries?');
    return asked.map((ref) => {
      const entry = entries.get(call.refs.id('e', ref) ?? '');
      if (!entry || entry.state === 'gone')
        return unfit(`There is no entry ${JSON.stringify(ref)}. list_entries shows what there is.`);
      return entry;
    });
  }

  function refused(error: unknown): IToolOutcome {
    if (!(error instanceof Refusal)) throw error;
    const now = namedMoment(core.now(), ports.profile.zone());
    const why = error instanceof Unfit ? error.why : 'That entry was changed or is done already.';
    const hint =
      error.code === 'past' ? ` It is now ${now}. Take a later time, or ask for one.` : '';
    return { output: `Nothing was saved. ${why}${hint}`, isError: true };
  }

  /** One line for each entry, as it stands now. */
  function lines(changed: readonly IEntry[], call: ICallContext, does: string): string {
    const view = lists.viewer();
    const zone = ports.profile.zone();
    return changed
      .map((entry) => `${does} ${call.refs.ref('e', entry.id)}: ${describe(view(entry), zone)}.`)
      .join('\n');
  }

  function attempt(work: () => IToolOutcome): IToolOutcome {
    try {
      return core.change(work);
    } catch (error) {
      return refused(error);
    }
  }

  return [
    {
      name: 'add_entry',
      description:
        'Put something on the agenda. remind: say it at that time. appointment: something happens at that time; you speak leadMinutes before, 60 if not given. look: look it up then and tell them at that time; do not look it up now. todo: no time, a date only if there is one. Take the date from the calendar above.',
      doing: 'planning',
      parameters: {
        type: 'object',
        properties: { kind: { type: 'string', enum: KINDS }, ...fields, repeat },
        required: ['kind', 'title'],
      },
      run: (args, call) =>
        attempt(() => {
          const { entry, isNew } = changes.add(given(meant(args)));
          if (isNew) offer.after(entry, 'asked');
          const said = isNew ? 'Saved' : 'This stands on the agenda already, nothing was added:';
          return {
            output: `${lines([entry], call, said)} Tell them this date and time.`,
            entries: [entry.id],
          };
        }),
    },
    {
      name: 'change_entries',
      description:
        'Change entries by ref; only what you give changes. repeat with every: once ends a repeat. done: true when they did it, false to take that back.',
      doing: 'planning',
      ownWishOnly: true,
      parameters: {
        type: 'object',
        properties: {
          refs,
          kind: { type: 'string', enum: KINDS },
          ...fields,
          repeat,
          done: { type: 'boolean' },
        },
        required: ['refs'],
      },
      many(args, call) {
        const ids = idsOf(args, call);
        const change = fitting(args);
        return ids.length > 0 && change
          ? { what: 'entries', does: 'change', ids, change }
          : undefined;
      },
      run: (args, call) =>
        attempt(() => {
          const done = typeof args['done'] === 'boolean' ? args['done'] : undefined;
          const wanted = meant(args);
          if (done === undefined && Object.keys(given(wanted)).length === 0)
            unfit('Say what is to change.');
          const changed = found(args, call).map((entry) => changes.edit(entry, wanted, done));
          const over = changed.filter(({ state }) => state === 'done');
          const open = changed.filter(({ state }) => state === 'open');
          return {
            output: [lines(over, call, 'Done'), lines(open, call, done ? 'Done for now' : 'Now')]
              .filter(Boolean)
              .join('\n'),
            entries: changed.map(({ id }) => id),
          };
        }),
    },
    {
      name: 'remove_entries',
      description: 'Remove entries by ref. They can be taken back for a day.',
      doing: 'planning',
      ownWishOnly: true,
      parameters: { type: 'object', properties: { refs }, required: ['refs'] },
      many(args, call) {
        const ids = idsOf(args, call);
        return ids.length > 0 ? { what: 'entries', does: 'remove', ids } : undefined;
      },
      run: (args, call) =>
        attempt(() => {
          const gone = found(args, call).map(changes.remove);
          return { output: lines(gone, call, 'Removed'), entries: gone.map(({ id }) => id) };
        }),
    },
    {
      name: 'list_entries',
      description: 'Open entries between two dates, when the list above is not enough.',
      // It only looks: a run that did nothing else has changed nothing.
      doing: 'recalling',
      parameters: {
        type: 'object',
        properties: { from: fields.date, to: fields.date },
        required: ['from', 'to'],
      },
      run(args, call) {
        const [from, to] = [String(args['from']), String(args['to'])];
        if (!isDate(from) || !isDate(to) || from > to)
          return { output: 'from and to are dates, YYYY-MM-DD, from first.', isError: true };
        const zone = ports.profile.zone();
        const views = lists.between(from, to);
        const listed = views
          .slice(0, MOST_LISTED)
          .map((view) => `${call.refs.ref('e', view.id)}: ${describe(view, zone)}`);
        const rest = views.length - listed.length;
        if (rest > 0) listed.push(`and ${rest} more; ask for fewer days`);
        return { output: listed.join('\n') || 'Nothing is set between these dates.' };
      },
    },
  ];
}
