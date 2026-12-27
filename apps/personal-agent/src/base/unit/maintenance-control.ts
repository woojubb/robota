/**
 * What a managed unit does when its host asks it to quiesce, resume or stop for a live change.
 *
 * Quiescing closes admission under a lease and decides whether the unit is idle. Stopping is only
 * valid inside that lease and happens in a fixed order: once the unit is idle its ingress is closed,
 * the browser is closed, every other process of the unit's user is cleared, every session is
 * checkpointed durably and the state directory is flushed. The unit is then sealed, so that no write
 * but the stop's own can change what was flushed, and idle is decided once more before admission
 * closes for good and the sessions' records are let go. A stop that is turned down before anything was
 * touched is a `conflict`, and the unit goes on as it was. Once the ingress is closed it cannot be
 * opened again, so a step that fails from there on is `failed`: the unit is left quiesced under its
 * lease and not stopped, and its caller ends it. Nothing here exits the process or listens on a
 * channel: the caller answers the host and exits after a `stopping` or a `failed` outcome.
 */
import { clearOtherProcesses, killProcess, procfsProcessTable } from './processes.js';
import { syncStateDirectory } from './state-sync.js';

import type { IUnitActivity } from './activity.js';
import type { TClearOutcome } from './processes.js';

export type TQuiesceAnswer = 'idle' | 'busy' | 'conflict';

export type TStopStep =
  'lease' | 'ingress' | 'browser' | 'processes' | 'checkpoint' | 'state' | 'idle';

export interface IStopFailure<Step extends TStopStep> {
  readonly step: Step;
  readonly message: string;
}

/** The stop was turned down and nothing was touched: the unit goes on as it was. */
export type TStopConflict = {
  readonly status: 'conflict';
  readonly failure: IStopFailure<'lease'>;
};

/**
 * The stop failed once it had begun closing the ingress, which cannot be undone: the unit can no
 * longer take clients, so it cannot go on as the lease promises and its caller ends it.
 */
export type TStopFailed = {
  readonly status: 'failed';
  readonly failure: IStopFailure<Exclude<TStopStep, 'lease'>>;
};

export type TStopOutcome =
  { readonly status: 'stopping' } | { readonly status: 'busy' } | TStopConflict | TStopFailed;

export interface IMaintenanceEffects {
  /** Stops taking clients: the listeners close and open client connections are dropped. */
  closeIngress(): Promise<void>;
  closeBrowser(): Promise<void>;
  clearProcesses(): Promise<TClearOutcome>;
  /** Saves every live session's record durably, or throws. */
  checkpointSessions(): void;
  /** Flushes the whole state directory, or throws. */
  syncState(): Promise<unknown>;
  /** Lets the sessions' records go, for whoever runs them next. */
  releaseSessions(): void;
}

export interface IMaintenanceController {
  quiesce(operationId: string, leaseMs: number): Promise<TQuiesceAnswer>;
  resume(operationId: string): 'released' | 'conflict';
  stop(operationId: string): Promise<TStopOutcome>;
}

const explain = (error: unknown): string =>
  error instanceof AggregateError
    ? `${error.message}: ${error.errors.map(explain).join('; ')}`
    : error instanceof Error
      ? error.message
      : String(error);

function conflict(message: string): TStopConflict {
  return { status: 'conflict', failure: { step: 'lease', message } };
}

function failure(step: Exclude<TStopStep, 'lease'>, message: string): TStopFailed {
  return { status: 'failed', failure: { step, message } };
}

/** The steps between the first and the last idle decision; the first one that fails ends the stop. */
async function runStopSteps(effects: IMaintenanceEffects): Promise<TStopFailed | undefined> {
  try {
    await effects.closeIngress();
  } catch (error) {
    return failure('ingress', explain(error));
  }
  try {
    await effects.closeBrowser();
  } catch (error) {
    return failure('browser', explain(error));
  }
  let cleared: TClearOutcome;
  try {
    cleared = await effects.clearProcesses();
  } catch (error) {
    return failure('processes', explain(error));
  }
  if (cleared.status === 'unsafe') return failure('processes', cleared.reason);
  if (cleared.status === 'survivors') {
    return failure('processes', `Processes survived: ${cleared.pids.join(', ')}`);
  }
  try {
    effects.checkpointSessions();
  } catch (error) {
    return failure('checkpoint', explain(error));
  }
  try {
    await effects.syncState();
  } catch (error) {
    return failure('state', explain(error));
  }
  return undefined;
}

/** How the last look repeats: admission is closed, so work still in flight ends within a few seconds. */
export interface IStopSettle {
  /** Looks after the first, and the wait between two of them. */
  readonly rounds: number;
  readonly waitMs: number;
  readonly sleep: (ms: number) => Promise<void>;
}

const DEFAULT_SETTLE: IStopSettle = {
  rounds: 30,
  waitMs: 100,
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

async function idleWithin(activity: IUnitActivity, settle: IStopSettle): Promise<boolean> {
  for (let round = 0; ; round += 1) {
    if (await activity.idle()) return true;
    if (round >= settle.rounds) return false;
    await settle.sleep(settle.waitMs);
  }
}

/**
 * Stops the unit's work inside the operation's active lease. Admission stays closed from the first idle
 * decision to the last, so nothing can start in between; any outcome but `stopping` hands the lease
 * back as it was. Work found before the ingress is closed is `busy` and nothing has been touched; from
 * the moment the ingress closes every failure, the last look included, is `failed`.
 */
export async function stopUnit(
  activity: IUnitActivity,
  effects: IMaintenanceEffects,
  operationId: string,
  settle: IStopSettle = DEFAULT_SETTLE,
): Promise<TStopOutcome> {
  const hold = activity.beginStop(operationId);
  if (hold === undefined) return conflict('No active lease for this operation');
  let stopped = false;
  try {
    if (!(await activity.idle())) return { status: 'busy' };
    const failed = await runStopSteps(effects);
    if (failed !== undefined) return failed;
    // Nothing but the stop's own writes may change the state from here: work that is still in flight
    // is counted, so the decision below sees it, and a stop that cannot finish lifts the seal.
    hold.seal();
    if (!(await idleWithin(activity, settle))) {
      return failure('idle', 'Work was still in flight after the state was flushed');
    }
    hold.complete();
    stopped = true;
    // The process ends without closing its sessions, and a next start in another container cannot tell
    // that it is gone: a conversation still held would be left alone as open elsewhere.
    effects.releaseSessions();
    return { status: 'stopping' };
  } finally {
    if (!stopped) hold.abort();
  }
}

export interface IMaintenanceControllerOptions {
  readonly activity: IUnitActivity;
  readonly stateDir: string;
  /** Closes what takes clients, first thing once the unit is idle; nothing when absent. */
  readonly closeIngress?: () => Promise<void>;
  readonly closeBrowser: () => Promise<void>;
  readonly checkpointSessions: () => void;
  /** Lets the sessions' records go, last thing once the unit has stopped for good; nothing when absent. */
  readonly releaseSessions?: () => void;
  /** Replace what clears the process table or flushes the state; the real ones when absent. */
  readonly clearProcesses?: () => Promise<TClearOutcome>;
  readonly syncState?: () => Promise<unknown>;
  /** How long the last look keeps looking; a few seconds when absent. */
  readonly settle?: IStopSettle;
}

export function createMaintenanceController(
  options: IMaintenanceControllerOptions,
): IMaintenanceController {
  const { activity } = options;
  const effects: IMaintenanceEffects = {
    closeIngress: options.closeIngress ?? (async () => undefined),
    closeBrowser: options.closeBrowser,
    checkpointSessions: options.checkpointSessions,
    clearProcesses:
      options.clearProcesses ??
      (() =>
        clearOtherProcesses({
          table: procfsProcessTable(),
          uid: process.getuid?.(),
          self: process.pid,
          kill: killProcess,
          sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
          now: Date.now,
        })),
    syncState: options.syncState ?? (() => syncStateDirectory(options.stateDir)),
    releaseSessions: options.releaseSessions ?? (() => undefined),
  };
  /** The stop in progress, or the one that succeeded, so a repeated request gets the same answer. */
  let current:
    { readonly operationId: string; readonly outcome: Promise<TStopOutcome> } | undefined;
  return {
    async quiesce(operationId, leaseMs) {
      if (activity.quiesce(operationId, leaseMs) === 'conflict') return 'conflict';
      const idle = await activity.idle();
      // A lease that ended meanwhile makes the decision moot, not a promise that nothing runs.
      return idle && activity.holds(operationId) ? 'idle' : 'busy';
    },
    resume: (operationId) => activity.resume(operationId),
    stop(operationId) {
      if (current !== undefined) {
        return current.operationId === operationId
          ? current.outcome
          : Promise.resolve(conflict('Another stop is in progress'));
      }
      const entry = {
        operationId,
        outcome: stopUnit(activity, effects, operationId, options.settle),
      };
      current = entry;
      void entry.outcome.then((outcome) => {
        if (outcome.status !== 'stopping' && current === entry) current = undefined;
      });
      return entry.outcome;
    },
  };
}
