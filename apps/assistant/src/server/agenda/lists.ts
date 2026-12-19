/** The agenda in the order of time, for the pages, the runs and the briefing. */
import type { IEntryView } from '../../shared/contract';
import type { IPorts } from '../person/ports';
import { repeatDate } from '../time/repeat';
import { addDays, zonedParts, zonedTime } from '../time/zone';
import type { IEntry, TEntries } from './entries';
import { titleOfBriefing } from './say';
import { viewOf } from './view';

export function createLists(ports: IPorts, entries: TEntries, now: () => number) {
  /** Looks up the person once for a whole list. */
  function viewer(): (entry: IEntry) => IEntryView {
    const zone = ports.profile.zone();
    const locale = ports.profile.locale();
    return (entry) => {
      const view = viewOf(entry, zone);
      return entry.kind === 'briefing' ? { ...view, title: titleOfBriefing(locale) } : view;
    };
  }

  function open(limit: number): IEntryView[] {
    const timed = entries.timed(now(), limit);
    return [...timed, ...entries.todos(limit - timed.length)].map(viewer());
  }

  /** The first day on or after `from` on which it comes, without a time ahead that was done already. */
  function comesOn(entry: IEntry, from: string, zone: string): string | undefined {
    const { repeat, date: start, time, happensAt } = entry;
    if (!repeat || !start || !time) return undefined;
    const date = repeatDate(repeat, start, from);
    const at = zonedTime(date, time, zone);
    const isDone = at > now() && happensAt !== null && at < happensAt;
    return isDone ? repeatDate(repeat, start, addDays(date, 1)) : date;
  }

  /** Something that repeats stands there once, at its first time between the two. */
  function between(from: string, to: string): IEntryView[] {
    const zone = ports.profile.zone();
    const view = viewer();
    const once = entries
      .happening(zonedTime(from, '00:00', zone), zonedTime(addDays(to, 1), '00:00', zone))
      .map(view);
    const repeated = entries.repeating().flatMap((entry) => {
      const date = comesOn(entry, from, zone);
      if (!date || date > to || !entry.time) return [];
      return [{ ...view(entry), at: new Date(zonedTime(date, entry.time, zone)).toISOString() }];
    });
    const timed = [...once, ...repeated].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
    const todos = entries
      .todos()
      .filter(({ date }) => date !== null && date >= from && date <= to)
      .map(view);
    return [...timed, ...todos];
  }

  /**
   * What a briefing at that time speaks of: what is still to come that day and the next, what has no time,
   * and what waits for an answer. Something that is told before it is in it neither before nor after.
   */
  function sight(at: number): string {
    const today = zonedParts(at, ports.profile.zone()).date;
    const tomorrow = addDays(today, 1);
    const ahead = [today, tomorrow]
      .flatMap((date) => between(date, date))
      .filter((entry) => entry.kind !== 'briefing' && entry.at && Date.parse(entry.at) > at);
    const todos = entries.todos().filter(({ date }) => date === null || date <= tomorrow);
    return JSON.stringify([
      ahead.map((entry) => [entry.title, entry.at]),
      todos.map(({ title, date }) => [title, date]),
      ports.actions.waiting(),
    ]);
  }

  return {
    viewer,
    open,
    between,
    sight,
    /** The page also shows what was done or removed within a day, to take it back. */
    page: (limit: number) => [...open(limit), ...entries.recent(now()).map(viewer())],
    /** What is left of today, without the briefing that tells it. */
    day() {
      const at = now();
      const today = zonedParts(at, ports.profile.zone()).date;
      const isAhead = (entry: IEntryView) => !entry.at || Date.parse(entry.at) > at;
      return {
        entries: between(today, today).filter(
          (entry) => entry.kind !== 'briefing' && isAhead(entry),
        ),
        overdue: entries
          .todos()
          .filter(({ date }) => date !== null && date < today)
          .map(viewer()),
        waiting: ports.actions.waiting(),
      };
    },
  };
}
export type TLists = ReturnType<typeof createLists>;
