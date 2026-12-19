/** What everybody together may use in a day: units and searches of the platform, letters and mails. */
import { dayOf, numberOf, textOf, type ISql } from '@robota-sdk/service-kit';

import type { IService } from '../person/ports';

/** What people ask stops here, so that what the assistant promised to prepare still has the rest. */
export const ASKED_SHARE = 0.9;
export const MAILS_PER_DAY = { letters: 100, mails: 500 } as const;

type TReserve = Parameters<IService['reserve']>[0];
type TSettle = Parameters<IService['settle']>[0];

const amount = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);

export function createBudget(sql: ISql, configured: { units: number; searches: number }) {
  // A limit that is missing or no number is none at all, and not one without an end.
  const limits = { units: amount(configured.units), searches: amount(configured.searches) };
  const used = (day: string, what: string) =>
    numberOf(sql.all('SELECT n FROM days WHERE day = ? AND what = ?', day, what)[0] ?? {}, 'n');
  const count = (day: string, what: string, n: number) =>
    sql.run(
      'INSERT INTO days (day, what, n) VALUES (?, ?, ?) ON CONFLICT (day, what) DO UPDATE SET n = MAX(0, n + excluded.n)',
      day,
      what,
      n,
    );

  return {
    /** Holds what a run may use; the same run again holds nothing more. */
    reserve(input: TReserve, now: number): { searches: number } | 'day_used' {
      return sql.transaction(() => {
        const held = sql.all('SELECT searches FROM holds WHERE run = ?', input.run)[0];
        if (held) return { searches: numberOf(held, 'searches') };
        const day = dayOf(now);
        const units = amount(input.units);
        const room = limits.units * (input.lane === 'asked' ? ASKED_SHARE : 1);
        if (used(day, 'units') + units > room) return 'day_used';
        const searches = Math.min(
          amount(input.searches),
          Math.max(0, limits.searches - used(day, 'searches')),
        );
        sql.run(
          'INSERT INTO holds (run, day, units, searches) VALUES (?, ?, ?, ?)',
          input.run,
          day,
          units,
          searches,
        );
        count(day, 'units', units);
        count(day, 'searches', searches);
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
          if (said !== undefined) count(day, what, amount(said) - numberOf(held, what));
        }
        sql.run('UPDATE holds SET settled = 1 WHERE run = ?', input.run);
      });
    },

    take(what: keyof typeof MAILS_PER_DAY, now: number): boolean {
      const day = dayOf(now);
      if (used(day, what) >= MAILS_PER_DAY[what]) return false;
      count(day, what, 1);
      return true;
    },

    /** Forgets the days before this one. */
    sweep(before: string): void {
      sql.run('DELETE FROM days WHERE day < ?', before);
      sql.run('DELETE FROM holds WHERE day < ?', before);
    },
  };
}
