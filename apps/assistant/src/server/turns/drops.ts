/**
 * What is left to do about a run whose turn has ended: stop it if it still works, report what it used, and
 * take it off the platform. Each step may be repeated, and is until it is known to be done.
 */
import { PlatformError, numberOf, textOf, type TRow } from '@robota-sdk/service-kit';

import type { ICore } from '../person/core';
import type { IHost } from '../person/ports';
import { runsOn } from '../platform-runs';
import { createBeside } from './beside';
import { isRefusal, pauseAfter } from './outside';
import { isOver, useOf, type IUse } from './run';

type TStep = 'stop' | 'settle' | 'delete';
interface IDrop {
  run: string;
  step: TStep;
  /** Absent: nobody can say what it used, and what was reserved for it stands. */
  use: IUse | undefined;
  tries: number;
}
export type TDrops = ReturnType<typeof createDrops>;

const dropOf = (row: TRow): IDrop => ({
  run: textOf(row, 'run'),
  step: row['step'] as TStep,
  use:
    row['units'] === null
      ? undefined
      : { units: numberOf(row, 'units'), searches: numberOf(row, 'searches') },
  tries: numberOf(row, 'tries'),
});

export function createDrops(core: ICore, host: IHost, closed: () => boolean, lookAgainMs: number) {
  const { sql } = core;
  const runs = runsOn(host.platform);
  /** Runs to see to now. The times in the table are for an object that was lost, and for waiting. */
  const due = new Set<string>();

  function count(use: IUse | undefined): void {
    if (use?.units) core.countToday('units', use.units);
    if (use?.searches) core.countToday('searches', use.searches);
  }

  function insert(run: string, step: TStep, use: IUse | undefined): void {
    sql.run(
      `INSERT INTO drops (run, step, units, searches, try_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (run) DO UPDATE SET step = excluded.step, units = excluded.units,
       searches = excluded.searches, tries = 0, try_at = excluded.try_at`,
      run,
      step,
      use?.units ?? null,
      use?.searches ?? null,
      core.now() + lookAgainMs,
    );
    due.add(run);
    work.go();
  }

  const next = (run: string, step: TStep, use: IUse | undefined): void =>
    sql.run(
      'UPDATE drops SET step = ?, units = ?, searches = ?, tries = 0, try_at = ? WHERE run = ?',
      step,
      use?.units ?? null,
      use?.searches ?? null,
      core.now() + lookAgainMs,
      run,
    );

  /** Asks it to stop and learns what it used. A run that never arrived keeps the use it was put down with. */
  async function stop(drop: IDrop): Promise<boolean> {
    await runs.cancelRun(drop.run);
    const run = await host.platform.getRun(drop.run, 0).catch((error: unknown) => {
      if (isRefusal(error, 'not_found')) return undefined;
      throw error;
    });
    if (run && !isOver(run)) return false;
    const use = run ? useOf(run) : drop.use;
    core.change(() => {
      count(use);
      next(drop.run, 'settle', use);
    });
    return true;
  }

  async function settle({ run, use }: IDrop): Promise<boolean> {
    await host.service.settle({ run, ...use });
    core.change(() => next(run, 'delete', use));
    return true;
  }

  async function remove({ run }: IDrop): Promise<boolean> {
    if ((await runs.deleteRun(run)).stopping > 0) return false;
    // Unless it was found to have arrived after all while this asked.
    core.change(() => sql.run("DELETE FROM drops WHERE run = ? AND step = 'delete'", run));
    return true;
  }

  const steps = { stop, settle, delete: remove };

  /** One step for one run. A step that did not get through waits, and the others go on. */
  async function round(): Promise<boolean> {
    const [run] = due;
    if (run === undefined) return false;
    const row = sql.all('SELECT * FROM drops WHERE run = ?', run)[0];
    const drop = row && dropOf(row);
    let through = false;
    try {
      through = drop !== undefined && (await steps[drop.step](drop));
    } catch (error) {
      const code = error instanceof PlatformError ? error.code : 'unknown';
      host.log('run not dropped', { step: drop?.step, code });
    }
    if (through) return true;
    due.delete(run);
    if (drop)
      core.change(() =>
        sql.run(
          'UPDATE drops SET try_at = ?, tries = ? WHERE run = ?',
          core.now() + pauseAfter(drop.tries),
          drop.tries + 1,
          run,
        ),
      );
    return true;
  }

  const work = createBeside(core, 'dropping runs', closed, round);
  return {
    idle: work.idle,

    /** The run is over. Inside the change that ends its turn. */
    finished(run: string, use: IUse | undefined): void {
      count(use);
      insert(run, 'settle', use);
    },
    /** It may be working still. `arrived`: the platform had it for certain. */
    abandoned(run: string, arrived: boolean): void {
      insert(run, 'stop', arrived ? undefined : { units: 0, searches: 0 });
    },

    nextTry(): number | undefined {
      const at = sql.all('SELECT MIN(try_at) AS at FROM drops')[0]?.['at'];
      return typeof at === 'number' ? at : undefined;
    },
    wake(now: number): void {
      const rows = sql.all('SELECT run FROM drops WHERE try_at <= ?', now);
      if (rows.length === 0) return;
      core.change(() =>
        sql.run('UPDATE drops SET try_at = ? WHERE try_at <= ?', now + lookAgainMs, now),
      );
      for (const row of rows) due.add(textOf(row, 'run'));
      work.go();
    },
  };
}
