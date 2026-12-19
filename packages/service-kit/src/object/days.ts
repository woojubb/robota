/** What was used or done in a day, counted by name in a table that the service brings. */
import { numberOf, type ISql } from '../sql.js';

export const DAYS_TABLE =
  'CREATE TABLE days (day TEXT NOT NULL, what TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, what)) WITHOUT ROWID';

/** Days are given as `dayOf` names them. */
export function createDayCounts(sql: ISql) {
  return {
    of: (day: string, what: string): number =>
      numberOf(sql.all('SELECT n FROM days WHERE day = ? AND what = ?', day, what)[0] ?? {}, 'n'),
    /** A correction may be negative; a count never is. */
    add(day: string, what: string, amount: number): void {
      sql.run(
        'INSERT INTO days (day, what, n) VALUES (?, ?, MAX(0, ?)) ON CONFLICT (day, what) DO UPDATE SET n = MAX(0, n + ?)',
        day,
        what,
        amount,
        amount,
      );
    },
    /** Forgets the days before this one. */
    forget: (before: string): void => sql.run('DELETE FROM days WHERE day < ?', before),
  };
}
