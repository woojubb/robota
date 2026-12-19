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

  /** Something that repeats stands there once, at its first time between the two. */
  function between(from: string, to: string): IEntryView[] {
    const zone = ports.profile.zone();
    const view = viewer();
    const once = entries
      .happening(zonedTime(from, '00:00', zone), zonedTime(addDays(to, 1), '00:00', zone))
      .map(view);
    const repeated = entries.repeating().flatMap((entry) => {
      const date = entry.repeat && entry.date ? repeatDate(entry.repeat, entry.date, from) : to;
      if (date > to || !entry.time) return [];
      return [{ ...view(entry), at: new Date(zonedTime(date, entry.time, zone)).toISOString() }];
    });
    const timed = [...once, ...repeated].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
    const todos = entries
      .todos()
      .filter(({ date }) => date !== null && date >= from && date <= to)
      .map(view);
    return [...timed, ...todos];
  }

  return {
    viewer,
    open,
    between,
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
