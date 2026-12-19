/** When each person's object has to act next, so that one whose alarm was lost is noticed and knocked at. */
import { numberOf, textOf, type ISql } from '@robota-sdk/service-kit';

const MINUTE_MS = 60_000;
/** An alarm rings within seconds; what is later than this was lost, or its object fails. */
export const OVERDUE_MS = MINUTE_MS;
/** This late, somebody should look. */
export const LATE_MS = 10 * MINUTE_MS;
export const KNOCKS_AT_ONCE = 20;
/** Shorter than the time between two rounds, so an object that answered without saying when is asked again. */
const NOT_AGAIN_MS = 4 * MINUTE_MS;
const LONGEST_PAUSE_MS = 60 * MINUTE_MS;

export function createWakes(sql: ISql) {
  return {
    expect(person: string, at: number | null): void {
      sql.run(
        'UPDATE people SET wake_at = ?, knock_at = 0, knocks = 0 WHERE id = ?',
        at === null ? null : Math.floor(at),
        person,
      );
    },

    /** Those to knock at now, the longest overdue first; each is named once in a round. */
    overdue(now: number): string[] {
      return sql.transaction(() => {
        const people = sql
          .all(
            'SELECT id FROM people WHERE wake_at < ? AND knock_at <= ? ORDER BY wake_at LIMIT ?',
            now - OVERDUE_MS,
            now,
            KNOCKS_AT_ONCE,
          )
          .map((row) => textOf(row, 'id'));
        for (const person of people)
          sql.run('UPDATE people SET knock_at = ? WHERE id = ?', now + NOT_AGAIN_MS, person);
        return people;
      });
    },

    /** An object that failed waits longer each time, so it does not stand before the others for ever. */
    knockFailed(person: string, now: number): void {
      const row = sql.all('SELECT knocks FROM people WHERE id = ?', person)[0];
      if (!row) return;
      const knocks = numberOf(row, 'knocks') + 1;
      const pause = Math.min(NOT_AGAIN_MS * 2 ** knocks, LONGEST_PAUSE_MS);
      sql.run(
        'UPDATE people SET knocks = ?, knock_at = ? WHERE id = ?',
        knocks,
        now + pause,
        person,
      );
    },

    late(now: number): number {
      const row = sql.all('SELECT COUNT(*) AS n FROM people WHERE wake_at < ?', now - LATE_MS)[0];
      return numberOf(row ?? {}, 'n');
    },
  };
}
