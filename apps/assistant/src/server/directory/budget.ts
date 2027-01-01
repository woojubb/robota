/** What everybody together may use in a day: units and searches of the platform, letters and mails. */
import { createDayCounts, dayOf, numberOf, textOf, type ISql } from '@robota-sdk/service-kit';

import type { IService } from '../person/ports';

/** What people ask stops here, so that what the assistant promised to prepare still has the rest. */
export const ASKED_SHARE = 0.9;
export const SERVICE_LIMITS = {
  letters: 100,
  mails: 500,
  temporarySearches: 20,
  remoteBrowsers: 40,
} as const;

type TReserve = Parameters<IService['reserve']>[0];
type TSettle = Parameters<IService['settle']>[0];

const amount = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);

export function createBudget(sql: ISql, configured: { units: number; searches: number }) {
  // A limit that is missing or no number is none at all, and not one without an end.
  const limits = { units: amount(configured.units), searches: amount(configured.searches) };
  const days = createDayCounts(sql);

  return {
    /** Holds what a run may use; the same run again holds nothing more. */
    reserve(input: TReserve, now: number): { searches: number } | 'day_used' {
      return sql.transaction(() => {
        const held = sql.all('SELECT searches FROM holds WHERE run = ?', input.run)[0];
        if (held) return { searches: numberOf(held, 'searches') };
        const day = dayOf(now);
        const units = amount(input.units);
        const room = limits.units * (input.lane === 'asked' ? ASKED_SHARE : 1);
        if (days.of(day, 'units') + units > room) return 'day_used';
        const searches = Math.min(
          amount(input.searches),
          Math.max(0, limits.searches - days.of(day, 'searches')),
        );
        sql.run(
          'INSERT INTO holds (run, day, units, searches) VALUES (?, ?, ?, ?)',
          input.run,
          day,
          units,
          searches,
        );
        days.add(day, 'units', units);
        days.add(day, 'searches', searches);
        return { searches };
      });
    },

    /** Puts what was used in the place of what was held, once. What is not said stays as held. */
    settle(input: TSettle): void {
      sql.transaction(() => {
        const held = sql.all('SELECT * FROM holds WHERE run = ? AND settled = 0', input.run)[0];
        if (!held) return;
        const day = textOf(held, 'day');
        for (const what of ['units', 'searches'] as const) {
          const said = input[what];
          if (said !== undefined) days.add(day, what, amount(said) - numberOf(held, what));
        }
        sql.run('UPDATE holds SET settled = 1 WHERE run = ?', input.run);
      });
    },

    take(what: keyof typeof SERVICE_LIMITS, now: number): boolean {
      const day = dayOf(now);
      if (days.of(day, what) >= SERVICE_LIMITS[what]) return false;
      days.add(day, what, 1);
      return true;
    },

    /** Forgets the days before this one. */
    sweep(before: string): void {
      days.forget(before);
      sql.run('DELETE FROM holds WHERE day < ?', before);
    },
  };
}
