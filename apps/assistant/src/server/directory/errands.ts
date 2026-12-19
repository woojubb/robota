/**
 * What the directory still has to bring about elsewhere. An errand is written together with what makes it
 * necessary and goes away only when it was done, so a restart or a failure in between loses none.
 */
import type { PlatformClient } from '@robota-sdk/agent-platform/client';
import { numberOf, textOf, type ISql } from '@robota-sdk/service-kit';

import type { IPersonObject, TRemote } from '../objects';

export interface IErrand {
  /**
   * `session`: tell the object that this session has ended. `quiet`: send no more reminder mails.
   * `empty`: take everything of somebody who left away. `runs`: ask the platform once more for what they
   * left there. `sweep`: drop what is past its time.
   */
  what: 'session' | 'quiet' | 'empty' | 'runs' | 'sweep';
  person?: string;
  /** The session's digest, or what the platform knows the person by. */
  detail?: string;
}
/** One that is being done. `asked`: how often it had been asked for by then. */
export type TClaimed = Required<IErrand> & { asked: number };

/** What the directory asks of a person's object. */
export type IPersonErrands = TRemote<Pick<IPersonObject, 'sessionEnded' | 'request' | 'erase'>>;
export interface IOutside {
  person(id: string): IPersonErrands;
  platform: Pick<PlatformClient, 'deleteEndUserRuns'>;
}

export const ERRANDS_AT_ONCE = 20;
/** Longer than one try may take: an errand that was begun is tried again only after that. */
const CLAIMED_MS = 2 * 60_000;
const FIRST_PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 60 * 60_000;

export function createErrands(sql: ISql) {
  const keys = (errand: IErrand) =>
    [errand.what, errand.person ?? '', errand.detail ?? ''] as const;
  const WHERE = 'WHERE what = ? AND person = ? AND detail = ?';

  return {
    /** Asked for again while it is being done, it is done once more: the first time may be too early. */
    add(errand: IErrand, at: number): void {
      sql.run(
        'INSERT INTO errands (what, person, detail, try_at) VALUES (?, ?, ?, ?) ON CONFLICT (what, person, detail) DO UPDATE SET asked = asked + 1',
        ...keys(errand),
        at,
      );
    },

    /** Those to do now. Each is put off at once, so that nobody begins it a second time meanwhile. */
    claim(now: number): TClaimed[] {
      return sql.transaction(() => {
        const due = sql
          .all(
            'SELECT what, person, detail, asked FROM errands WHERE try_at <= ? ORDER BY try_at LIMIT ?',
            now,
            ERRANDS_AT_ONCE,
          )
          .map((row) => ({
            what: textOf(row, 'what') as IErrand['what'],
            person: textOf(row, 'person'),
            detail: textOf(row, 'detail'),
            asked: numberOf(row, 'asked'),
          }));
        for (const errand of due)
          sql.run(`UPDATE errands SET try_at = ? ${WHERE}`, now + CLAIMED_MS, ...keys(errand));
        return due;
      });
    },

    done(errand: TClaimed, now: number): void {
      sql.run(`DELETE FROM errands ${WHERE} AND asked = ?`, ...keys(errand), errand.asked);
      // Still there: it was asked for again meanwhile.
      sql.run(`UPDATE errands SET try_at = ? ${WHERE}`, now, ...keys(errand));
    },

    putOff(errand: IErrand, now: number): void {
      const row = sql.all(`SELECT tries FROM errands ${WHERE}`, ...keys(errand))[0];
      if (!row) return;
      const tries = numberOf(row, 'tries');
      const pause = Math.min(FIRST_PAUSE_MS * 2 ** tries, LONGEST_PAUSE_MS);
      sql.run(
        `UPDATE errands SET tries = ?, try_at = ? ${WHERE}`,
        tries + 1,
        now + pause,
        ...keys(errand),
      );
    },

    /** Nothing has to be told to the object of somebody who leaves. */
    dropOf: (person: string): void => sql.run('DELETE FROM errands WHERE person = ?', person),

    nextAt(): number | undefined {
      const at = sql.all('SELECT MIN(try_at) AS at FROM errands')[0]?.['at'];
      return typeof at === 'number' ? at : undefined;
    },
  };
}

/** Does one errand. False: not yet, ask again. */
export async function runErrand(errand: IErrand, outside: IOutside): Promise<boolean> {
  const { person = '', detail = '' } = errand;
  switch (errand.what) {
    case 'session':
      await outside.person(person).sessionEnded(detail);
      return true;
    case 'quiet': {
      const { status } = await outside.person(person).request({
        method: 'PATCH',
        path: '/profile',
        query: {},
        body: { mailReminders: false },
        session: '',
      });
      return status === 200;
    }
    case 'empty':
      return outside.person(person).erase();
    case 'runs': {
      const { stopping, more } = await outside.platform.deleteEndUserRuns(detail);
      return stopping === 0 && !more;
    }
    default:
      return true;
  }
}
