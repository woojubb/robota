/** The person's SQL rows and daily counts for runs left after their turns. */
import {
  createLeftovers,
  type ILeftover,
  type TLeftoverStep,
} from '@robota-sdk/agent-platform/caller';
import {
  useOf,
  type IAgentRunUse,
  type TAgentRun,
} from '@robota-sdk/agent-platform-robota/contract';
import { numberOf, textOf, type TRow } from '@robota-sdk/service-kit';

import type { ICore } from '../person/core';
import type { IHost } from '../person/ports';

export type TDrops = ReturnType<typeof createDrops>;

/** Existing rows encode a reservation to release without deleting the run that owns the id. */
const FOREIGN = { units: -1, searches: -1 } as const;
const isForeign = (use: IAgentRunUse | undefined): boolean =>
  use?.units === FOREIGN.units && use.searches === FOREIGN.searches;

const dropOf = (row: TRow): ILeftover<IAgentRunUse> => ({
  run: textOf(row, 'run'),
  step: row['step'] as TLeftoverStep,
  use:
    row['units'] === null
      ? undefined
      : { units: numberOf(row, 'units'), searches: numberOf(row, 'searches') },
  tries: numberOf(row, 'tries'),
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
      useOf,
      count(use) {
        if (use?.units) core.countToday('units', use.units);
        if (use?.searches) core.countToday('searches', use.searches);
      },
      settle: (run, use) =>
        host.service.settle(isForeign(use) ? { run, units: 0, searches: 0 } : { run, ...use }),
      deleteAfterSettle: (use) => !isForeign(use),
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
      leftovers.release(run, FOREIGN);
    },
    nextTry: leftovers.nextAt,
  };
}
