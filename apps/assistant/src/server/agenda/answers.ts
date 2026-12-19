/** What the person answers to a reminder: done, again in an hour, or again tomorrow. */
import { addDays, zonedParts, zonedTime } from '@robota-sdk/service-kit';

import type { TReminderAnswer } from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse } from '../person/feature';
import type { IPorts } from '../person/ports';
import type { TChanges } from './changes';
import type { IEntry, TEntries } from './entries';
import type { IOccurrence, TOccurrences } from './occurrences';

const HOUR_MS = 3_600_000;

export function createAnswers(
  core: ICore,
  ports: IPorts,
  entries: TEntries,
  occurrences: TOccurrences,
  changes: TChanges,
) {
  /** An hour from now, or the same time on the clock tomorrow. */
  function askedFor(answer: Exclude<TReminderAnswer, 'done'>, { dueAt }: IOccurrence): number {
    const now = core.now();
    if (answer === 'hour') return now + HOUR_MS;
    const zone = ports.profile.zone();
    return zonedTime(addDays(zonedParts(now, zone).date, 1), zonedParts(dueAt, zone).time, zone);
  }

  /** It would still be of use then: before an appointment begins, and before the entry speaks by itself. */
  function isOfUse(at: number, entry: IEntry, { eventAt }: IOccurrence): boolean {
    const end = entry.kind === 'appointment' ? eventAt : Infinity;
    return at < end && at < (entry.speaksAt ?? Infinity);
  }

  const canBeAnswered = (entry: IEntry, occurrence: IOccurrence) =>
    (entry.kind === 'remind' || entry.kind === 'appointment') &&
    entry.state === 'open' &&
    occurrence.state === 'told' &&
    occurrences.lastTold(entry.id)?.id === occurrence.id;

  return {
    /** The buttons a reminder still has. Only the latest of an entry has any. */
    left(entry: IEntry, id: string): TReminderAnswer[] {
      const occurrence = occurrences.get(id);
      if (!occurrence || !canBeAnswered(entry, occurrence)) return [];
      if (entry.againAt !== null) return ['done'];
      const later = (['hour', 'tomorrow'] as const).filter(
        (answer) =>
          !(answer === 'tomorrow' && entry.repeat) &&
          isOfUse(askedFor(answer, occurrence), entry, occurrence),
      );
      return ['done', ...later];
    },

    take(id: string, answer: TReminderAnswer): IEntry {
      const occurrence = occurrences.get(id) ?? refuse('not_found');
      const entry = entries.get(occurrence.entry) ?? refuse('not_found');
      if (answer === 'done' && (entry.state === 'done' || occurrence.state === 'done'))
        return entry;
      if (!canBeAnswered(entry, occurrence)) refuse('conflict');
      if (answer === 'done')
        return entry.repeat ? changes.finishTold(entry, id) : changes.edit(entry, {}, true);
      if (answer === 'tomorrow' && entry.repeat) refuse('invalid');
      const againAt = askedFor(answer, occurrence);
      if (!isOfUse(againAt, entry, occurrence)) {
        // What repeats is told again by then anyway; for an appointment it would be too late.
        return entry.kind === 'appointment' ? refuse('past') : entry;
      }
      const happensAt = entry.kind === 'appointment' ? entry.happensAt : againAt;
      return changes.store({ ...entry, againAt, againOf: occurrence.id, happensAt });
    },
  };
}
