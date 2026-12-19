/** The person's SQL rows and daily counts for runs left after their turns. */
import {
  createLeftovers,
  isRefusal,
  type ILeftover,
  type TLeftoverStep,
} from '@robota-sdk/agent-platform/caller';
import { PlatformApiError, type ISubmitRunBody } from '@robota-sdk/agent-platform/client';
import {
  useOf,
  type IAgentRunUse,
  type TAgentRun,
} from '@robota-sdk/agent-platform-robota/contract';
import { numberOf, textOf, type TRow } from '@robota-sdk/service-kit';

import type { ICore } from '../person/core';
import type { IHost } from '../person/ports';

export type TDrops = ReturnType<typeof createDrops>;

/** Existing rows encode a reservation to release without deleting an unowned or absent run. */
const RELEASE_ONLY = { units: -1, searches: -1 } as const;
const isReleaseOnly = (use: IAgentRunUse | undefined): boolean =>
  use?.units === RELEASE_ONLY.units && use.searches === RELEASE_ONLY.searches;

const dropOf = (row: TRow): ILeftover<IAgentRunUse> => ({
  run: textOf(row, 'run'),
  step: row['step'] as TLeftoverStep,
  use:
    row['units'] === null
      ? undefined
      : { units: numberOf(row, 'units'), searches: numberOf(row, 'searches') },
  tries: numberOf(row, 'tries'),
  tryAt: numberOf(row, 'try_at'),
});

export function createDrops(core: ICore, host: IHost, closed: () => boolean, lookAgainMs: number) {
  const { sql } = core;
  const leftovers = createLeftovers<IAgentRunUse, TAgentRun>({
    ground: { now: core.now, change: core.change, beside: core.beside, log: host.log },
    closed,
    lookAgainMs,
    client: {
      cancelRun: (id) => host.platform.cancelRun(id),
      deleteRun: (id) => host.platform.deleteRun(id),
    },
    rows: {
      get(run) {
        const row = sql.all('SELECT * FROM drops WHERE run = ?', run)[0];
        return row && dropOf(row);
      },
      still(drop) {
        return (
          sql.all(
            `SELECT 1 FROM drops WHERE run = ? AND step = ? AND units IS ? AND searches IS ?
           AND tries = ? AND try_at = ?`,
            drop.run,
            drop.step,
            drop.use?.units ?? null,
            drop.use?.searches ?? null,
            drop.tries,
            drop.tryAt,
          ).length > 0
        );
      },
      put(run, step, use, tries, tryAt) {
        sql.run(
          `INSERT INTO drops (run, step, units, searches, tries, try_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (run) DO UPDATE SET step = excluded.step, units = excluded.units,
           searches = excluded.searches, tries = excluded.tries, try_at = excluded.try_at`,
          run,
          step,
          use?.units ?? null,
          use?.searches ?? null,
          tries,
          tryAt,
        );
      },
      remove: (run, step) => sql.run('DELETE FROM drops WHERE run = ? AND step = ?', run, step),
      due: (now) =>
        sql.all('SELECT run FROM drops WHERE try_at <= ?', now).map((row) => textOf(row, 'run')),
      nextAt() {
        const at = sql.all('SELECT MIN(try_at) AS at FROM drops')[0]?.['at'];
        return typeof at === 'number' ? at : undefined;
      },
    },
    host: {
      async beforeStop(run) {
        const turn = sql.all(
          "SELECT request, state, ended_at FROM turns WHERE run = ? AND state IN ('stopped', 'failed')",
          run,
        )[0];
        const kept = turn?.['request'];
        if (typeof kept !== 'string') {
          // An older ready stop has no kept body to prove ownership; leave its run alone.
          const row = sql.all('SELECT units, searches FROM drops WHERE run = ?', run)[0];
          return row?.['units'] === 0 && row['searches'] === 0
            ? { kind: 'foreign', use: RELEASE_ONLY }
            : { kind: 'owned' };
        }
        if (turn?.['state'] === 'failed') {
          try {
            await host.platform.getRun(run);
          } catch (error) {
            if (!isRefusal(error, 'not_found')) throw error;
            // A failed turn must not start a new run merely to clean up. Its last PUT may still be in flight.
            const endedAt = turn['ended_at'];
            if (typeof endedAt === 'number' && core.now() - endedAt < lookAgainMs)
              throw new PlatformApiError('network', 0, 'A submitted run may still arrive');
            return { kind: 'foreign', use: RELEASE_ONLY };
          }
        }
        try {
          await host.platform.putRun(run, JSON.parse(kept) as ISubmitRunBody);
          return { kind: 'owned' };
        } catch (error) {
          if (isRefusal(error, 'run_conflict')) return { kind: 'foreign', use: RELEASE_ONLY };
          throw error;
        }
      },
      stopRecorded(run) {
        sql.run(
          "UPDATE turns SET request = NULL WHERE run = ? AND state IN ('stopped', 'failed')",
          run,
        );
      },
      useOf,
      count(use) {
        if (use?.units) core.countToday('units', use.units);
        if (use?.searches) core.countToday('searches', use.searches);
      },
      settle: (run, use) =>
        host.service.settle(isReleaseOnly(use) ? { run, units: 0, searches: 0 } : { run, ...use }),
      deleteAfterSettle: (use) => !isReleaseOnly(use),
    },
  });

  return {
    ...leftovers,
    /** A run may have arrived. With no arrival, the reservation has no use. */
    abandoned(run: string, arrived: boolean): void {
      leftovers.abandoned(run, arrived ? undefined : { units: 0, searches: 0 });
    },
    /** The platform's id belongs to another request; release only our reservation. */
    taken(run: string): void {
      leftovers.release(run, RELEASE_ONLY);
    },
    nextTry: leftovers.nextAt,
  };
}
