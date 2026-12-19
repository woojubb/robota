/**
 * Speaks up at the time. What is told, the item in the conversation and the next time are one step, so an
 * alarm that rings twice, early or hours late tells once.
 */
import { errorKind } from '@robota-sdk/service-kit';

import type { IItem } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IHost, INewItem, IPorts, TOwnOutcome } from '../person/ports';
import { zonedParts } from '../time/zone';
import { awayFrom } from './away';
import { sayDay } from './day';
import type { IEntry, TEntries } from './entries';
import type { TLists } from './lists';
import {
  entryOfOccurrence,
  occurrenceId,
  type IOccurrence,
  type TOccurrences,
} from './occurrences';
import { LATE_MS, sayNotLooked, sayPaused, sayReminder, voiceOf } from './say';
import { eventAfter, following, newestDue, prepareAt } from './timing';

/** How long a look is waited for that is still being worked on, or has to wait for another one. */
const PATIENCE_MS = 20 * 60_000;
/** An entry that cannot be told is tried again after this, and keeps no other one waiting. */
const STUMBLE_MS = 60_000;

type TMoment = Pick<IOccurrence, 'id' | 'entry' | 'dueAt' | 'eventAt'>;
type TWords = { text: string } & Pick<INewItem, 'sources' | 'turn' | 'used'>;

export function createTelling(
  core: ICore,
  ports: IPorts,
  host: IHost,
  entries: TEntries,
  occurrences: TOccurrences,
  lists: TLists,
) {
  const zone = () => ports.profile.zone();

  function put(entry: IEntry, cause: IItem['cause'], moment: TMoment, words: TWords): void {
    ports.thread.refresh('entry', entry.id);
    ports.thread.add({
      who: 'assistant',
      cause,
      ...words,
      ...(cause === 'reminder'
        ? { cards: [{ kind: 'entry', id: entry.id, occurrence: moment.id }] }
        : {}),
      deliver: { urgency: 'set', at: moment.dueAt },
    });
    const { turn, used } = words;
    if (turn && used) ports.memory.link(used, turn, 'used');
  }

  /** What a run found, with where it comes from and what it rests on. */
  function brought(found: IOccurrence | undefined): TWords | undefined {
    if (!found?.text) return undefined;
    const { text, sources, turn, used } = found;
    return {
      text,
      ...(sources ? { sources } : {}),
      ...(turn ? { turn } : {}),
      ...(used ? { used } : {}),
    };
  }

  function remind(entry: IEntry, moment: TMoment, again: boolean, now: number): void {
    const { title } = entry;
    const { dueAt, eventAt } = moment;
    const text = sayReminder({ title, dueAt, eventAt, again }, now, ports.profile.get());
    put(entry, 'reminder', moment, { text });
  }

  function tellLook(entry: IEntry, moment: TMoment, found: IOccurrence | undefined, now: number) {
    // What comes once has done its work.
    if (!entry.repeat) entries.save({ ...entry, state: 'done' });
    const listener = ports.profile.get();
    const isLate = now - moment.dueAt > LATE_MS;
    const words = brought(found) ?? { text: sayNotLooked(entry.title, listener) };
    put(entry, 'look', moment, {
      ...words,
      text: isLate ? `${voiceOf(listener).sorry}\n\n${words.text}` : words.text,
    });
  }

  function brief(
    entry: IEntry,
    moment: TMoment,
    found: IOccurrence | undefined,
    now: number,
  ): void {
    const listener = ports.profile.get();
    if (now >= awayFrom(ports)) return put(entry, 'notice', moment, { text: sayPaused(listener) });
    const isLate = now - moment.dueAt > LATE_MS;
    // Otherwise it may speak of what is not so any more, or rest on a memory that was deleted.
    const holds =
      found?.sight === lists.sight(moment.dueAt) && found.memoryRev === core.revs().memory;
    const words = brought(found);
    if (words && holds && !isLate) return put(entry, 'briefing', moment, words);
    const text = sayDay(lists.day(), now, listener);
    put(entry, 'briefing', moment, { text: isLate ? `${voiceOf(listener).sorry}\n${text}` : text });
  }

  /** A briefing is of its day, and of a pause only the first is told. */
  function isToBeSilent(entry: IEntry, dueAt: number, now: number): boolean {
    if (entry.kind !== 'briefing') return false;
    const isOfAnotherDay = zonedParts(dueAt, zone()).date !== zonedParts(now, zone()).date;
    const away = awayFrom(ports);
    return isOfAnotherDay || (now >= away && occurrences.wasToldSince(entry.id, away));
  }

  function tell(entry: IEntry, now: number): void {
    const { at, of } = newestDue(entry, now, zone());
    const moment = { id: occurrenceId(entry, at), entry: entry.id, dueAt: at, eventAt: of };
    const found = occurrences.get(moment.id);
    // Others are looked up first: it stays due for that, and is told when it was or when patience ends.
    const isToBegin = entry.kind === 'look' && entry.prepareAt !== null && !found;
    if (isToBegin && now < at + PATIENCE_MS) {
      entries.save({ ...entry, speaksAt: at, speaksOf: of });
      return entries.putOff(entry.id, at + PATIENCE_MS);
    }
    const silent = isToBeSilent(entry, at, now);
    occurrences.missPrepared(entry.id, silent ? undefined : moment.id);
    const moved = { ...entry, ...following(entry, of, now, zone()), againAt: null, againOf: null };
    const next = { ...moved, prepareAt: prepareAt(moved, now) };
    entries.save(next);
    if (silent) return;
    if (entry.kind === 'look' && found?.state === 'preparing' && now < at + PATIENCE_MS)
      return occurrences.waitFor(found.id, at + PATIENCE_MS);
    if (!occurrences.markTold(moment, now)) return;
    if (entry.kind === 'look') tellLook(next, moment, found, now);
    else if (entry.kind === 'briefing') brief(next, moment, found, now);
    else remind(next, moment, false, now);
  }

  function tellAgain(entry: IEntry, now: number): void {
    const before = entry.againOf === null ? undefined : occurrences.get(entry.againOf);
    const dueAt = entry.againAt ?? now;
    const next: IEntry = {
      ...entry,
      happensAt: eventAfter(entry, now, zone()) ?? entry.happensAt,
      againAt: null,
      againOf: null,
    };
    entries.save(next);
    if (before?.state !== 'told') return;
    const eventAt = entry.kind === 'appointment' ? before.eventAt : dueAt;
    remind(next, { id: before.id, entry: entry.id, dueAt, eventAt }, true, now);
  }

  function handle(id: string, now: number): void {
    const entry = entries.get(id);
    if (!entry) return;
    if (entry.state === 'gone') {
      entries.drop(id);
      ports.thread.refresh('entry', id);
    } else if (entry.speaksAt !== null && entry.speaksAt <= now) tell(entry, now);
    else if (entry.againAt !== null && entry.againAt <= now) tellAgain(entry, now);
    else entries.save({ ...entry, happensAt: eventAfter(entry, now, zone()) ?? entry.happensAt });
  }

  function giveUpWaiting(id: string, now: number): void {
    const found = occurrences.get(id);
    const entry = found && entries.get(found.entry);
    if (found && entry && occurrences.markTold(found, now)) tellLook(entry, found, found, now);
  }

  /** One step for each, so that one that fails is tried again by itself and the others are told. */
  function oneByOne(
    ids: readonly string[],
    work: (id: string) => void,
    putOff: (id: string) => void,
  ): void {
    for (const id of ids)
      try {
        core.change((change) => {
          change.touch('agenda');
          work(id);
        });
      } catch (error) {
        host.log('stumbled', { part: 'reminder', why: errorKind(error) });
        core.change(() => putOff(id));
      }
  }

  return {
    due(now: number): void {
      oneByOne(
        entries.due(now),
        (id) => handle(id, now),
        (id) => entries.putOff(id, now + STUMBLE_MS),
      );
      oneByOne(
        occurrences.waitedFor(now),
        (id) => giveUpWaiting(id, now),
        (id) => occurrences.waitFor(id, now + STUMBLE_MS),
      );
    },

    /** A run works on it: it is not begun again. */
    preparing(id: string): void {
      const entry = entries.get(entryOfOccurrence(id));
      if (!entry?.speaksAt || occurrenceId(entry, entry.speaksAt) !== id) return;
      const moment = { id, entry: entry.id, dueAt: entry.speaksAt, eventAt: entry.speaksOf ?? 0 };
      const sight = entry.kind === 'briefing' ? lists.sight(moment.dueAt) : null;
      core.change(() => {
        occurrences.startPreparing(moment, { sight, memory: core.revs().memory });
        // Its time came while it waited to begin: from now on its result is waited for.
        const begun = entries.get(entry.id);
        if (entry.kind === 'look' && moment.dueAt <= core.now() && begun) tell(begun, core.now());
      });
    },

    /** Keeps the result until its time, or tells it when that has come already. */
    prepared(id: string, outcome: TOwnOutcome): void {
      core.change((change) => {
        if (!occurrences.keepPrepared(id, outcome)) return;
        const found = occurrences.get(id);
        const entry = found && entries.get(found.entry);
        if (!entry || !found?.waitUntil) return;
        change.touch('agenda');
        if (occurrences.markTold(found, core.now())) tellLook(entry, found, found, core.now());
      });
    },
  };
}
export type TTelling = ReturnType<typeof createTelling>;
