/**
 * The one admission every kind of work in the agent passes through, so a managed unit can learn that
 * nothing is running and that nothing new will start.
 *
 * A producer takes a permit before it yields and holds it until its work has settled; while a
 * maintenance lease is active, or after the unit has stopped for good, no permit is handed out and the
 * producer leaves what it stands for untouched. State that is not a promise (an owed redaction, a
 * sign-in waiting for its browser) is counted through `count`, work that is already running through
 * `track`; neither is ever refused.
 *
 * It is the `sessionActivity` of the runtime, so a model turn of any origin is held by the SDK on the
 * same permits. A session opened for one unit of work that already holds a permit gets that permit's
 * own admission, so what the work does inside is not refused halfway because a lease began meanwhile.
 */
import type { ISessionActivity } from '@robota-sdk/agent-framework';

export const UNIT_PAUSED_MESSAGE =
  'The agent is paused for maintenance. Try again once it reopens.';

export const UNIT_SEALED_MESSAGE = 'The agent is stopping and changes nothing more.';

/** What a writer asks before it writes: the unit's state is flushed and sealed once a stop gets that far. */
export interface IUnitSeal {
  readonly sealed: boolean;
}

/** Refuses a write that is not the stop's own once the unit is sealed. */
export function assertUnsealed(seal: IUnitSeal | undefined): void {
  if (seal?.sealed === true) throw new Error(UNIT_SEALED_MESSAGE);
}

/** How long the unit must stay idle between the two looks of an idle decision. */
const QUIET_MS = 250;

export interface IUnitTimers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface IUnitActivityOptions {
  /** Where lease timers run; a lease is housekeeping and never keeps the process alive. */
  readonly timers?: IUnitTimers;
  /** Waits out the quiet interval of an idle decision. */
  readonly pause?: (ms: number) => Promise<void>;
  readonly quietMs?: number;
}

export interface IUnitPermit {
  release(): void;
  /** The admission for sessions opened on behalf of this permit: admitted for as long as it is held. */
  readonly activity: ISessionActivity;
}

export interface IUnitStopHold {
  /**
   * The state is flushed: from here every write that is not the stop's own is refused, so nothing can
   * change what was flushed. Writers that were already in flight are counted, and the last idle
   * decision sees them.
   */
  seal(): void;
  /** The stop succeeded: admission closes for good, and the seal stays. */
  complete(): void;
  /** The stop failed: the lease goes on as before and the seal is lifted. */
  abort(): void;
}

export interface IUnitActivityStats {
  readonly permits: number;
  /** Permits released more than once, which a real gate counts as work that never ended. */
  readonly doubleReleases: number;
  readonly pending: Readonly<Record<string, number>>;
}

export interface IUnitActivity extends ISessionActivity, IUnitSeal {
  /** A permit to hold until the work has settled, or `undefined` while admission is closed. */
  enter(): (() => void) | undefined;
  admit(): IUnitPermit | undefined;
  /** Counts work that is already running until it settles. It is never refused. */
  track<T>(task: Promise<T>): Promise<T>;
  /** Counts pending state that is not a promise; the unit is idle only while every count is zero. */
  count(label: string, size: () => number): void;
  readonly open: boolean;
  stats(): IUnitActivityStats;
  /** Closes admission under a lease; the same operation renews it. */
  quiesce(operationId: string, leaseMs: number): 'quiesced' | 'conflict';
  /** Ends the operation's lease, now and for the life of the process. */
  resume(operationId: string): 'released' | 'conflict';
  /** Whether the operation holds the active lease. */
  holds(operationId: string): boolean;
  /** No permit held and nothing pending, observed twice across a quiet interval. */
  idle(): Promise<boolean>;
  /** Pins the operation's lease for a stop; `undefined` outside an active lease of that operation. */
  beginStop(operationId: string): IUnitStopHold | undefined;
}

const defaultTimers: IUnitTimers = {
  set: (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return timer;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const noop = (): void => undefined;

export function createUnitActivity(options: IUnitActivityOptions = {}): IUnitActivity {
  const timers = options.timers ?? defaultTimers;
  const quietMs = options.quietMs ?? QUIET_MS;
  const pause =
    options.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let permits = 0;
  let doubleReleases = 0;
  const counts = new Map<string, () => number>();
  /** Operations whose lease was ended; a late request for one is refused. */
  const ended = new Set<string>();
  interface ILease {
    readonly operationId: string;
    readonly leaseMs: number;
    timer: unknown;
  }
  let lease: ILease | undefined;
  let stopping = false;
  let stopped = false;
  let sealed = false;

  const open = (): boolean => lease === undefined && !stopped;
  const idleNow = (): boolean =>
    permits === 0 && [...counts.values()].every((size) => size() === 0);

  const counted = (): (() => void) => {
    permits += 1;
    let left = false;
    return () => {
      if (left) {
        doubleReleases += 1;
        return;
      }
      left = true;
      permits -= 1;
    };
  };

  const arm = (operationId: string, leaseMs: number): void => {
    if (lease !== undefined) timers.clear(lease.timer);
    const mine: ILease = { operationId, leaseMs, timer: undefined };
    // A lease that lapses mid-stop is held until the stop ends: the stop is what it was for.
    mine.timer = timers.set(() => {
      if (lease === mine && !stopping) lease = undefined;
    }, leaseMs);
    lease = mine;
  };

  const admit = (): IUnitPermit | undefined => {
    if (!open()) return undefined;
    const release = counted();
    let held = true;
    return {
      release: () => {
        held = false;
        release();
      },
      activity: { enter: () => (held ? noop : undefined) },
    };
  };

  return {
    enter: () => admit()?.release,
    admit,
    track(task) {
      const release = counted();
      void task.then(release, release);
      return task;
    },
    count(label, size) {
      counts.set(label, size);
    },
    get open() {
      return open();
    },
    get sealed() {
      return sealed;
    },
    stats: () => ({
      permits,
      doubleReleases,
      pending: Object.fromEntries([...counts].map(([label, size]) => [label, size()])),
    }),
    quiesce(operationId, leaseMs) {
      if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0) {
        throw new RangeError('A lease is a positive whole number of milliseconds');
      }
      if (stopped || stopping || ended.has(operationId)) return 'conflict';
      if (lease !== undefined && lease.operationId !== operationId) return 'conflict';
      arm(operationId, leaseMs);
      return 'quiesced';
    },
    resume(operationId) {
      if (stopped || stopping) return 'conflict';
      if (lease?.operationId === operationId) {
        timers.clear(lease.timer);
        lease = undefined;
      }
      ended.add(operationId);
      return 'released';
    },
    holds: (operationId) => !stopped && lease?.operationId === operationId,
    async idle() {
      if (!idleNow()) return false;
      await pause(quietMs);
      return idleNow();
    },
    beginStop(operationId) {
      if (stopped || stopping || lease?.operationId !== operationId) return undefined;
      const mine = lease;
      stopping = true;
      let settled = false;
      return {
        seal() {
          if (!settled) sealed = true;
        },
        complete() {
          if (settled) return;
          settled = true;
          timers.clear(mine.timer);
          lease = undefined;
          stopping = false;
          stopped = true;
        },
        abort() {
          if (settled) return;
          settled = true;
          stopping = false;
          sealed = false;
          arm(mine.operationId, mine.leaseMs);
        },
      };
    },
  };
}
