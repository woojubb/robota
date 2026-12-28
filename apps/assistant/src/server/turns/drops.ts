/** The person's SQL rows and daily counts for runs left after their turns. */
import {
  createLeftovers,
  isRefusal,
  type ILeftover,
  type TLeftoverStep,
} from '@robota-sdk/agent-platform/caller';
import type { ISubmitRunBody } from '@robota-sdk/agent-platform/client';
import {
  AGENT_RUN,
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
  /** An ended turn keeps its exact request until this run id is fenced and cleanup has finished. */
  async function retire(run: string): Promise<boolean> {
    const kept = sql.all('SELECT request FROM turns WHERE run = ?', run)[0]?.['request'];
    const proof =
      typeof kept === 'string'
        ? (JSON.parse(kept) as ISubmitRunBody)
        : { legacy: { capability: AGENT_RUN, endUserId: host.endUser() } };
    return (await host.platform.retireRun(run, proof)).present;
  }
  function clearRequest(run: string): void {
    sql.run(
      "UPDATE turns SET request = NULL WHERE run = ? AND state IN ('done', 'failed', 'stopped')",
      run,
    );
  }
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
        try {
          return (await retire(run)) ? { kind: 'owned' } : { kind: 'foreign', use: RELEASE_ONLY };
        } catch (error) {
          if (isRefusal(error, 'run_conflict')) return { kind: 'foreign', use: RELEASE_ONLY };
          throw error;
        }
      },
      stopRecorded: clearRequest,
      async beforeDelete(run) {
        try {
          return await retire(run);
        } catch (error) {
          if (isRefusal(error, 'run_conflict')) return false;
          throw error;
        }
      },
      deleteRecorded: clearRequest,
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

/** Register before dispatch so even an interrupted screen request is fenced, accounted and
 * deleted by the existing run worker. No screenshot or question is needed in Desk storage. */
export function planScreenCleanup(core: ICore, run: string, deadline: number): () => void {
  core.change(() =>
    core.sql.run("INSERT INTO drops(run,step,try_at) VALUES (?,'stop',?)", run, deadline),
  );
  return () =>
    core.change(() =>
      core.sql.run(
        "UPDATE drops SET try_at=? WHERE run=? AND step='stop' AND try_at=?",
        core.now(),
        run,
        deadline,
      ),
    );
}
