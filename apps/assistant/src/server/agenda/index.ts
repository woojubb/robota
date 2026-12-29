/** What is to come: entries, the moments they speak, and what the person answered. */
import { LIMITS, type IEntryView, type TCard, type TReminderAnswer } from '../../shared/contract';
import type { ICore } from '../person/core';
import { Refusal, refuse, type IFeature } from '../person/feature';
import type { IHost, IPorts, IAgenda } from '../person/ports';
import { createAnswers } from './answers';
import { createChanges } from './changes';
import { createEntries, type IEntry } from './entries';
import { createLists } from './lists';
import { createOccurrences, occurrenceId } from './occurrences';
import { createOffer } from './offer';
import { TABLES } from './schema';
import { createTelling } from './telling';
import { createTools } from './tools';
import { given } from './wish';

/** The briefing stands beside what people put there themselves. */
const MOST_OPEN = LIMITS.entries + 1;
const ANSWERS: readonly TReminderAnswer[] = ['done', 'hour', 'tomorrow'];

export function createAgenda(core: ICore, ports: IPorts, host: IHost) {
  const entries = createEntries(core.sql);
  const occurrences = createOccurrences(core.sql, () => ports.usage.trigger());
  const changes = createChanges(core, ports, entries, occurrences);
  const lists = createLists(ports, entries, () => core.now());
  const telling = createTelling(core, ports, host, entries, occurrences, lists);
  const answers = createAnswers(core, ports, entries, occurrences, changes);
  const offer = createOffer(core, ports, entries);

  const view = (entry: IEntry): IEntryView => lists.viewer()(entry);
  const known = (id: string | undefined): IEntry => entries.get(id ?? '') ?? refuse('not_found');

  const port: IAgenda = {
    view(id) {
      const entry = entries.get(id);
      return entry && view(entry);
    },
    card(id, occurrence): TCard | undefined {
      const entry = entries.get(id);
      if (!entry) return undefined;
      return {
        kind: 'entry',
        entry: view(entry),
        ...(occurrence ? { occurrence, answers: answers.left(entry, occurrence) } : {}),
      };
    },
    open: lists.open,
    between: lists.between,
    next() {
      const found = entries.next(core.now());
      return found && { title: found.title, at: new Date(found.at).toISOString() };
    },
    briefing: changes.briefing,
    setBriefing: changes.setBriefing,
    zoneChanged: changes.zoneChanged,
    toPrepare: (now) =>
      entries.toPrepare(now).flatMap((entry) =>
        entry.speaksAt === null || entry.prepareAt === null
          ? []
          : {
              occurrence: occurrenceId(entry, entry.speaksAt),
              kind: entry.kind === 'briefing' ? 'briefing' : 'look',
              title: view(entry).title,
              tellAt: entry.speaksAt,
              prepareAt: entry.prepareAt,
            },
      ),
    prepareAt: entries.prepareAt,
    preparing: telling.preparing,
    prepared: telling.prepared,
    applyMany({ ids, does, change = {} }, updatedAt) {
      const apply = (id: string): boolean => {
        const entry = entries.get(id);
        if (entry?.state !== 'open' || view(entry).updatedAt !== updatedAt[id]) return false;
        try {
          if (does === 'remove') changes.remove(entry);
          else changes.edit(entry, change, change['done'] === true || undefined);
          return true;
        } catch (error) {
          // Allowed days later, it may not be possible any more.
          if (error instanceof Refusal) return false;
          throw error;
        }
      };
      const done = core.change(() => ids.filter(apply));
      return { done, left: ids.filter((id) => !done.includes(id)) };
    },
  };

  const feature = {
    name: 'agenda',
    tables: TABLES,
    routes: {
      'GET /agenda': () => ({ entries: lists.page(MOST_OPEN) }),
      'POST /agenda': ({ body }) =>
        core.change(() => {
          const { entry, isNew } = changes.add(given(body));
          if (isNew) offer.after(entry, 'by hand');
          return { entry: view(entry) };
        }),
      'PATCH /agenda/:id': ({ params, body }) => {
        const { state, ...fields } = body;
        if (state !== undefined && state !== 'open' && state !== 'done') refuse('invalid');
        const done = state === undefined ? undefined : state === 'done';
        return { entry: view(changes.edit(known(params[0]), fields, done)) };
      },
      'DELETE /agenda/:id': ({ params }) => ({ entry: view(changes.remove(known(params[0]))) }),
      'POST /occurrences/:id': ({ params, body }) => {
        const answer = ANSWERS.find((one) => one === body['answer']) ?? refuse('invalid');
        return { entry: view(answers.take(params[0] ?? '', answer)) };
      },
    },
    tools: createTools(core, ports, entries, changes, lists, offer),
    wakeAt() {
      const times = [entries.wakeAt(), occurrences.waitUntil(), offer.wakeAt()];
      const found = times.filter((at) => at !== undefined);
      return found.length > 0 ? Math.min(...found) : undefined;
    },
    onWake(now) {
      telling.due(now);
      offer.due(now);
    },
    export: () => ({
      agenda: entries.all().map((entry) => ({
        ...view(entry),
        told: occurrences
          .of(entry.id)
          .flatMap(({ toldAt }) => (toldAt === null ? [] : new Date(toldAt).toISOString())),
      })),
    }),
  } satisfies IFeature;
  return { port, feature };
}
