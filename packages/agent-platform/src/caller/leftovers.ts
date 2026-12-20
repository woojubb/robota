/** Stop, settle, and delete every run that may have arrived after its caller has moved on. */
import { PlatformApiError } from '../client/client.js';
import type { IRunDeletionView, IRunView } from '../contracts/index.js';
import { createBeside, type ICallerGround } from './beside.js';
import { noneWhenGone, pauseAfter } from './outside.js';

export type TLeftoverStep = 'stop' | 'settle' | 'delete';
export type TStopVerdict<TUse> = { kind: 'owned' } | { kind: 'foreign'; use: TUse };

export interface ILeftover<TUse> {
  run: string;
  step: TLeftoverStep;
  use: TUse | undefined;
  tries: number;
  tryAt: number;
}

export interface ILeftovers<TUse> {
  finished(run: string, use: TUse | undefined): void;
  abandoned(run: string, use?: TUse): void;
  /** Release a reservation for an id that names somebody else's request, without touching that run. */
  release(run: string, use: TUse): void;
  nextAt(): number | undefined;
  wake(now: number): void;
  idle(): Promise<void>;
}

export interface ILeftoverParts<TUse, R extends IRunView> {
  ground: ICallerGround;
  closed(): boolean;
  lookAgainMs: number;
  client: {
    cancelRun(id: string): Promise<R>;
    deleteRun(id: string): Promise<IRunDeletionView>;
  };
  rows: {
    get(run: string): ILeftover<TUse> | undefined;
    /** True only while the row still contains the attempt that was read before the outside call. */
    still(drop: ILeftover<TUse>): boolean;
    put(
      run: string,
      step: TLeftoverStep,
      use: TUse | undefined,
      tries: number,
      tryAt: number,
    ): void;
    remove(run: string, step: TLeftoverStep): void;
    due(now: number): string[];
    nextAt(): number | undefined;
  };
  host: {
    /** Confirm ownership before cancelling an id whose request may still be in flight. */
    beforeStop?(run: string): Promise<TStopVerdict<TUse>>;
    /** Runs when an unowned or absent run is released without deletion. */
    stopRecorded?(run: string): void;
    /** Fences the id before removing a completed run, or returns false if no owned run remains. */
    beforeDelete?(run: string): Promise<boolean>;
    /** Runs in the transaction that removes a completed cleanup row. */
    deleteRecorded?(run: string): void;
    useOf(run: R): TUse | undefined;
    count(use: TUse | undefined): void;
    settle(run: string, use: TUse | undefined): Promise<void>;
    deleteAfterSettle?(use: TUse | undefined): boolean;
  };
}

export function createLeftovers<TUse, R extends IRunView>({
  ground,
  closed,
  lookAgainMs,
  client,
  rows,
  host,
}: ILeftoverParts<TUse, R>): ILeftovers<TUse> {
  const due = new Set<string>();

  function put(run: string, step: TLeftoverStep, use: TUse | undefined): void {
    rows.put(run, step, use, 0, ground.now() + lookAgainMs);
    due.add(run);
    work.go();
  }

  async function step(drop: ILeftover<TUse>): Promise<boolean> {
    const { run, use } = drop;
    if (drop.step === 'stop') {
      const verdict = await host.beforeStop?.(run);
      if (verdict?.kind === 'foreign') {
        ground.change(() => {
          if (!rows.still(drop)) return;
          rows.put(run, 'settle', verdict.use, 0, ground.now() + lookAgainMs);
          host.stopRecorded?.(run);
        });
        return true;
      }
      const view = await client.cancelRun(run).catch(noneWhenGone);
      if (
        view &&
        view.status !== 'succeeded' &&
        view.status !== 'failed' &&
        view.status !== 'cancelled'
      )
        return false;
      const actual = view ? host.useOf(view) : use;
      ground.change(() => {
        if (!rows.still(drop)) return;
        host.count(actual);
        rows.put(run, 'settle', actual, 0, ground.now() + lookAgainMs);
      });
      return true;
    }
    if (drop.step === 'settle') {
      await host.settle(run, use);
      ground.change(() => {
        if (!rows.still(drop)) return;
        if (host.deleteAfterSettle?.(use) === false) rows.remove(run, 'settle');
        else rows.put(run, 'delete', use, 0, ground.now() + lookAgainMs);
      });
      return true;
    }
    if ((await host.beforeDelete?.(run)) === false) {
      ground.change(() => {
        if (!rows.still(drop)) return;
        rows.remove(run, 'delete');
        host.deleteRecorded?.(run);
      });
      return true;
    }
    if (!rows.still(drop)) return true;
    if ((await client.deleteRun(run)).stopping > 0) return false;
    ground.change(() => {
      if (!rows.still(drop)) return;
      rows.remove(run, 'delete');
      host.deleteRecorded?.(run);
    });
    return true;
  }

  async function round(): Promise<boolean> {
    const [run] = due;
    if (run === undefined) return false;
    const drop = rows.get(run);
    let through = false;
    try {
      through = drop !== undefined && (await step(drop));
    } catch (error) {
      const code = error instanceof PlatformApiError ? error.code : 'unknown';
      ground.log('run not dropped', { step: drop?.step, code });
    }
    if (through) return true;
    const delayed =
      drop &&
      ground.change(() => {
        if (!rows.still(drop)) return false;
        rows.put(run, drop.step, drop.use, drop.tries + 1, ground.now() + pauseAfter(drop.tries));
        return true;
      });
    // A newer row is due now. Work it before resting, without overwriting what arrived meanwhile.
    if (delayed || !rows.get(run)) due.delete(run);
    return true;
  }

  const work = createBeside(ground, 'dropping runs', closed, round);
  return {
    idle: work.idle,
    finished(run, use): void {
      host.count(use);
      put(run, 'settle', use);
    },
    abandoned(run, use): void {
      const changed = ground.change(() => {
        const row = rows.get(run);
        // A later receipt cannot turn settlement or deletion back into a stop.
        if (row && (row.step !== 'stop' || row.use === undefined || use !== undefined))
          return false;
        // While stopping, an unknown use supersedes zero: the request may have arrived.
        rows.put(run, 'stop', use, 0, ground.now() + lookAgainMs);
        return true;
      });
      if (changed) {
        due.add(run);
        work.go();
      }
    },
    release: (run, use) => put(run, 'settle', use),
    nextAt: rows.nextAt,
    wake(now): void {
      const runs = rows.due(now);
      if (runs.length === 0) return;
      ground.change(() => {
        for (const run of runs) {
          const drop = rows.get(run);
          if (drop) rows.put(run, drop.step, drop.use, drop.tries, now + lookAgainMs);
        }
      });
      for (const run of runs) due.add(run);
      work.go();
    },
  };
}
