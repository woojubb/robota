/** How many letters the person may still approve: fewer in the first 24 hours, when nobody knows them yet. */
import { LIMITS } from '../../shared/contract';
import type { ICore } from '../person/core';
import type { IPorts } from '../person/ports';

const DAY_MS = 86_400_000;

/** Beside the letters themselves, so that removing the words of one gives no other one free. */
export const ALLOWANCE_TABLE =
  'CREATE TABLE letters_counted (action TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID';

export function createAllowance({ sql, now }: ICore, ports: IPorts) {
  const since = (at: number) =>
    Number(sql.all('SELECT COUNT(*) AS n FROM letters_counted WHERE at >= ?', at)[0]?.['n'] ?? 0);

  return {
    /** Counts a letter, unless the person has approved as many as they may. */
    take(action: string): boolean {
      const at = now();
      const openedAt = ports.profile.openedAt();
      // The first 24 hours are over two days of the calendar; later on a day is a UTC day, as everywhere.
      const isFree =
        at - openedAt < DAY_MS
          ? since(openedAt) < LIMITS.lettersFirstDay
          : since(at - (at % DAY_MS)) < LIMITS.lettersPerDay;
      if (!isFree) return false;
      sql.run('DELETE FROM letters_counted WHERE at < ?', at - 2 * DAY_MS);
      sql.run('INSERT INTO letters_counted (action, at) VALUES (?, ?)', action, at);
      return true;
    },
    /** The letter never reached the mail service. */
    giveBack: (action: string) => sql.run('DELETE FROM letters_counted WHERE action = ?', action),
  };
}
export type TAllowance = ReturnType<typeof createAllowance>;
