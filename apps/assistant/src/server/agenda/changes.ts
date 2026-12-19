/** What people change on the agenda, by hand or by asking for it. */
import { zonedParts } from '@robota-sdk/service-kit';

import { LIMITS, type IProfile } from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse } from '../person/feature';
import type { IPorts } from '../person/ports';
import { DAY_MS, type IEntry, type TEntries } from './entries';
import type { TOccurrences } from './occurrences';
import { eventAfter, following, planned, prepareAt, resumed, type TMoments } from './timing';
import { wishOf } from './view';
import { given, sameTimes, unfit, wish, type IGiven, type IWish } from './wish';

const USUAL_BRIEFING = '08:00';
/** What stood before anything was told or put off. */
const FRESH = { againAt: null, againOf: null, prepareAt: null, goneAt: null } as const;

export function createChanges(
  core: ICore,
  ports: IPorts,
  entries: TEntries,
  occurrences: TOccurrences,
) {
  const zone = () => ports.profile.zone();
  const today = () => zonedParts(core.now(), zone()).date;

  function store(entry: IEntry): IEntry {
    core.change((change) => {
      change.touch('agenda');
      if (entry.kind === 'briefing') change.touch('profile');
      entries.save(entry);
      ports.thread.refresh('entry', entry.id);
    });
    return entry;
  }

  /** Told apart from how it stood, and prepared anew for how it stands. */
  function renewed(entry: IEntry, to: Partial<IEntry>): IEntry {
    const now = core.now();
    const next = { ...entry, ...to, updatedAt: Math.max(now, entry.updatedAt + 1) };
    return store({ ...next, prepareAt: next.state === 'open' ? prepareAt(next, now) : null });
  }

  /** A change of people: what was put off ends, and what was prepared for how it stood is not told. */
  function changed(entry: IEntry, to: Partial<IEntry>): IEntry {
    return core.change(() => {
      occurrences.missPrepared(entry.id);
      return renewed(entry, { ...FRESH, ...to });
    });
  }

  function made(wanted: IWish, id: string): IEntry {
    const now = core.now();
    const { date, repeat } = wanted;
    return {
      ...FRESH,
      id,
      kind: wanted.kind,
      title: wanted.title,
      state: 'open',
      // What comes once is its moment, wherever the person goes; what repeats follows their clock.
      date: wanted.kind === 'todo' || repeat ? (date ?? null) : null,
      time: repeat ? (wanted.time ?? null) : null,
      repeat: repeat ?? null,
      leadMinutes: wanted.leadMinutes,
      ...planned(wanted, now, zone()),
      createdAt: now,
      updatedAt: now,
    };
  }

  function hasRoom(): void {
    if (entries.isFull(core.now()))
      unfit(
        `The agenda is full with ${LIMITS.entries} entries. Something has to go first.`,
        'full',
      );
  }

  function fits(wanted: IWish, except?: string): void {
    if (wanted.kind === 'todo' && wanted.date && wanted.date < today())
      unfit('That day has passed.', 'past');
    if (wanted.kind !== 'look' || !wanted.repeat) return;
    const looks = entries.repeating().filter(({ kind, id }) => kind === 'look' && id !== except);
    if (looks.length >= LIMITS.repeatingLooks)
      unfit(`Only ${LIMITS.repeatingLooks} looks may repeat. One of them has to go first.`, 'full');
  }

  /** The entry there is, when it already says the same at the same time. */
  function add(input: IGiven): { entry: IEntry; isNew: boolean } {
    const wanted = wish(input, undefined, today());
    const entry = made(wanted, core.newId());
    const twin = entries.twin(entry);
    if (twin) return { entry: twin, isNew: false };
    fits(wanted);
    hasRoom();
    return {
      entry: store({ ...entry, prepareAt: prepareAt(entry, core.now()) }),
      isNew: true,
    };
  }

  function briefingChange(entry: IEntry, input: IGiven): Partial<IEntry> {
    const other = Object.keys(input).some((key) => key !== 'time');
    if (other || !input.time)
      unfit('Of the briefing only the time can be changed; it comes every day.');
    const next = { ...entry, time: input.time ?? entry.time };
    return { time: next.time, ...untold(next) };
  }

  function change(entry: IEntry, input: IGiven): IEntry {
    if (entry.state !== 'open') refuse('conflict');
    if (entry.kind === 'briefing') return changed(entry, briefingChange(entry, input));
    const before = wishOf(entry, zone());
    const wanted = wish(input, before, today());
    if (!sameTimes(wanted, before)) {
      fits(wanted, entry.id);
      const { createdAt: _made, ...rest } = made(wanted, entry.id);
      // What was told before spoke of how it stood then: its card has nothing more to ask.
      const last = occurrences.lastTold(entry.id);
      if (last) occurrences.finish(last.id);
      return changed(entry, rest);
    }
    if (wanted.title === entry.title) return entry;
    // A new name leaves the times alone, also one that was put off to or is waited for.
    occurrences.missUpcoming(entry.id);
    return renewed(entry, { title: wanted.title });
  }

  /** Kept with what is done or removed, in case that is taken back. */
  const putOff = ({ againAt, againOf }: IEntry) => ({ againAt, againOf });

  function remove(entry: IEntry): IEntry {
    if (entry.state === 'gone') return entry;
    return changed(entry, { state: 'gone', goneAt: core.now(), ...putOff(entry) });
  }

  /** The moments of an entry taken up again, without those that were told already. */
  function untold(entry: IEntry): TMoments {
    const now = core.now();
    const moments = resumed(entry, now, zone());
    const isTold =
      moments.speaksOf !== null && occurrences.lastTold(entry.id)?.eventAt === moments.speaksOf;
    return isTold ? following(entry, moments.speaksOf ?? now, now, zone()) : moments;
  }

  /** The next time it happens, without one that was done ahead of its time. */
  function comesNext(entry: IEntry): number | null {
    const next = eventAfter(entry, core.now(), zone());
    return next === undefined ? null : Math.max(next, entry.happensAt ?? next);
  }

  /** Of what repeats, only what was told is done; every time to come stays. */
  function finishTold(entry: IEntry, told: string): IEntry {
    return core.change(() => {
      occurrences.finish(told);
      return changed(entry, { happensAt: comesNext(entry) });
    });
  }

  /** What comes once is over; of what repeats this time is, also when it was done before its time today. */
  function finish(entry: IEntry): IEntry {
    if (entry.state === 'gone') refuse('conflict');
    if (entry.kind === 'briefing') unfit('A briefing cannot be done. It can be removed.');
    if (entry.state === 'done') return entry;
    const last = occurrences.lastTold(entry.id);
    if (last) occurrences.finish(last.id);
    if (!entry.repeat) return changed(entry, { state: 'done', ...putOff(entry) });
    const now = core.now();
    const next = entry.speaksOf;
    if (next !== null && zonedParts(next, zone()).date === today())
      return changed(entry, {
        ...following(entry, next, now, zone()),
        happensAt: eventAfter(entry, next, zone()) ?? null,
      });
    return changed(entry, { happensAt: comesNext(entry) });
  }

  /** Takes back that something was done or, within a day, that it was removed. */
  function reopen(entry: IEntry): IEntry {
    const now = core.now();
    if (entry.state === 'open') return entry;
    if (entry.state === 'gone' && entry.kind !== 'briefing' && now >= (entry.goneAt ?? 0) + DAY_MS)
      refuse('not_found');
    if (entry.kind !== 'briefing') hasRoom();
    const { againAt, againOf } = entry;
    if (againAt === null || againOf === null || againAt <= now)
      return changed(entry, { state: 'open', ...untold(entry) });
    // It stands as it was: what was put off is still to come, and before anything else.
    occurrences.unfinish(againOf);
    return changed(entry, { state: 'open', againAt, againOf });
  }

  return {
    store,
    add,
    remove,
    finishTold,
    /** Fields that change, and whether it is done. All of it or, when something is refused, nothing. */
    edit(entry: IEntry, fields: Readonly<Record<string, unknown>>, done?: boolean): IEntry {
      const input = given(fields);
      return core.change(() => {
        const open = done === false ? reopen(entry) : entry;
        const next = Object.keys(input).length > 0 ? change(open, input) : open;
        return done ? finish(next) : next;
      });
    },

    setBriefing(change: Partial<IProfile['briefing']>): void {
      const found = entries.briefing();
      const entry: IEntry = found ?? {
        ...made(
          {
            kind: 'briefing',
            title: '',
            date: today(),
            time: USUAL_BRIEFING,
            repeat: { every: 'day' },
            leadMinutes: 0,
          },
          core.newId(),
        ),
        state: 'gone',
      };
      const on = change.on ?? entry.state === 'open';
      const time = change.at ?? entry.time;
      if (found && on === (entry.state === 'open') && time === entry.time) return;
      const next = { ...entry, time };
      changed(entry, { time, state: on ? 'open' : 'gone', ...untold(next) });
    },
    briefing(): IProfile['briefing'] {
      const entry = entries.briefing();
      return { on: entry?.state === 'open', at: entry?.time ?? USUAL_BRIEFING };
    },

    /** What repeats moves with the person's clock; what comes once stays the moment it is. */
    zoneChanged(): void {
      const now = core.now();
      for (const entry of entries.repeating()) {
        // Its time has come and the alarm tells it, which then sets the next time by the new clock.
        if (entry.speaksAt !== null && entry.speaksAt <= now) continue;
        const moments = untold(entry);
        if (moments.speaksAt === entry.speaksAt && moments.happensAt === entry.happensAt) continue;
        occurrences.missUpcoming(entry.id);
        const stillBefore =
          entry.againAt !== null && entry.againAt < (moments.speaksAt ?? Infinity);
        renewed(entry, {
          ...moments,
          ...(stillBefore ? { happensAt: entry.againAt } : { againAt: null, againOf: null }),
        });
      }
    },
  };
}
export type TChanges = ReturnType<typeof createChanges>;
