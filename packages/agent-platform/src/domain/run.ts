/**
 * The run lifecycle as pure transitions:
 * `queued -> running -> (requires_action -> queued -> running ->)* succeeded | failed | cancelled`.
 * Each pass through `running` is a segment with its own claim and lease. A transition returns the next run,
 * or undefined when it is not allowed from the current state. Nothing here touches storage or time;
 * callers pass the instant and any new id.
 */
import { RUN_ERROR_CODES, type IRunError, type IUsage } from '../contracts/index.js';
import { utf8Length } from '../kernel/body.js';
import { addMs } from '../kernel/clock.js';
import type { IRun } from './records.js';

/** How one segment ended. Usage is that segment's own; the run keeps the running total. */
export type ISettlement =
  | {
      status: 'succeeded' | 'failed' | 'cancelled';
      result?: unknown;
      error?: IRunError;
      usage?: IUsage;
      /** On success: what a later run may continue from. */
      state?: unknown;
    }
  | {
      status: 'requires_action';
      /** What the caller is asked, public. */
      action: unknown;
      /** Where the next segment resumes, private. */
      state: unknown;
      usage?: IUsage;
    };

export const UNKNOWN_USAGE: IUsage = { units: 0, detail: {}, status: 'unknown' };

/**
 * Bounds on what an executor may store, checked where the data is, in UTF-8 bytes as written: a settlement
 * stays inside one data-host command, and a whole run record inside one storage row.
 */
export const MAX_STEPS = 400;
const MAX_STEP_BYTES = 32 * 1024;
const MAX_STEPS_BYTES = 4 * 1024 * 1024;
const MAX_ACTION_BYTES = 64 * 1024;
const MAX_STATE_BYTES = 512 * 1024;
const MAX_RESULT_BYTES = 256 * 1024;

/** A queued or running run holds an executor or is about to; a waiting run does not. */
export function isActive(run: IRun): boolean {
  return run.status === 'queued' || run.status === 'running';
}

/** Only a queued run can be claimed, so each segment starts at most once. */
export function claim(run: IRun, owner: string, now: string, leaseMs: number): IRun | undefined {
  if (run.status !== 'queued') return undefined;
  return {
    ...run,
    status: 'running',
    startedAt: run.startedAt ?? now,
    lease: { owner, expiresAt: addMs(now, leaseMs) },
  };
}

/** The owner keeps the lease by heartbeat; the returned run tells it whether a cancel was requested. */
export function heartbeat(
  run: IRun,
  owner: string,
  now: string,
  leaseMs: number,
): IRun | undefined {
  if (run.status !== 'running' || run.lease?.owner !== owner) return undefined;
  return { ...run, lease: { owner, expiresAt: addMs(now, leaseMs) } };
}

/** The lease owner notes what its segment will have used; see `IRun.spending`. */
export function noteSpending(run: IRun, owner: string, usage: IUsage): IRun | undefined {
  if (run.status !== 'running' || run.lease?.owner !== owner) return undefined;
  return { ...run, spending: usage };
}

/** The lease owner appends public steps while it works; `bytes` is their size from `measureProgress`. */
export function progress(
  run: IRun,
  owner: string,
  steps: unknown[],
  bytes: number,
): IRun | undefined {
  if (run.status !== 'running' || run.lease?.owner !== owner) return undefined;
  return {
    ...run,
    steps: [...(run.steps ?? []), ...steps],
    stepBytes: (run.stepBytes ?? 0) + bytes,
  };
}

/** A run at its end, without what only a further segment would read: its request, state and answer. */
function end(
  run: IRun,
  status: 'succeeded' | 'failed' | 'cancelled',
  now: string,
  error?: IRunError,
): IRun {
  const {
    request: _request,
    lease: _lease,
    action: _action,
    answer: _answer,
    state: _state,
    spending: _spending,
    cancelRequested: _cancelRequested,
    ...rest
  } = run;
  return { ...rest, status, finishedAt: now, ...(error !== undefined ? { error } : {}) };
}

/**
 * A queued or waiting run is cancelled at once; a running run is asked to stop at its next heartbeat.
 * Returns the run unchanged when there is nothing to cancel.
 */
export function requestCancel(run: IRun, now: string): IRun {
  if (run.status === 'queued' || run.status === 'requires_action')
    return end(run, 'cancelled', now);
  if (run.status === 'running') return { ...run, cancelRequested: true };
  return run;
}

/** Cancels a run that did not end yet, to be deleted once it has. */
export function discard(run: IRun, now: string): IRun {
  return { ...requestCancel(run, now), discard: true };
}

/**
 * Finish a segment. With an owner the lease must still be that owner's. Without one (recovery) it must
 * have expired. A run asked to cancel ends cancelled however the segment ended, and drops its result.
 * `actionId` and `actionExpiresAt` name the action when the segment asks its caller for one.
 */
export function settle(
  run: IRun,
  owner: string | undefined,
  settlement: ISettlement,
  now: string,
  action?: { id: string; expiresAt: string },
): IRun | undefined {
  if (run.status !== 'running') return undefined;
  if (owner !== undefined && run.lease?.owner !== owner) return undefined;
  if (owner === undefined && run.lease !== undefined && run.lease.expiresAt >= now)
    return undefined;
  const usage = addUsage(run.usage, settlement.usage ?? UNKNOWN_USAGE);
  if (run.cancelRequested === true) return { ...end(run, 'cancelled', now), usage };
  if (settlement.status === 'requires_action') {
    if (!action) return undefined;
    const { lease: _lease, answer: _answer, spending: _spending, ...rest } = run;
    return {
      ...rest,
      status: 'requires_action',
      usage,
      state: settlement.state,
      action: { id: action.id, request: settlement.action, expiresAt: action.expiresAt },
    };
  }
  const { status, result, state, error } = settlement;
  return {
    ...end(run, status, now, error),
    ...(status === 'succeeded' && result !== undefined ? { result } : {}),
    // A run keeps a state only when it succeeded and saved one; a later run may then continue from it.
    ...(status === 'succeeded' && state !== undefined ? { state } : {}),
    usage,
  };
}

/**
 * The caller answers the run's current action: it is queued again with the answer, for the next segment.
 * An answer to another action, or after the action expired, is refused (undefined).
 */
export function answer(run: IRun, actionId: string, value: unknown, now: string): IRun | undefined {
  if (run.status !== 'requires_action' || run.action?.id !== actionId) return undefined;
  if (run.action.expiresAt < now) return undefined;
  const { action: _action, ...rest } = run;
  return { ...rest, status: 'queued', queuedAt: now, answer: value };
}

/**
 * A queued run no executor took in time fails as `unavailable`. One that never started cost nothing and
 * may simply be submitted again; one queued again after an answer keeps what its earlier segments spent.
 */
export function abandon(run: IRun, now: string): IRun | undefined {
  if (run.status !== 'queued') return undefined;
  return end(run, 'failed', now, {
    code: 'unavailable',
    message:
      run.startedAt === undefined
        ? 'No executor took this run in time; submit a new run to retry'
        : 'No executor took the next segment of this run in time',
  });
}

/** A waiting run whose action was not answered in time fails as `expired`. */
export function expire(run: IRun, now: string): IRun | undefined {
  if (run.status !== 'requires_action' || !run.action || run.action.expiresAt >= now)
    return undefined;
  return end(run, 'failed', now, {
    code: 'expired',
    message: 'The run waited for an answer that did not come in time',
  });
}

/** A run whose executor vanished is failed, never started again: a second attempt would be a second paid call. */
export function interrupt(run: IRun, now: string): IRun | undefined {
  return settle(
    run,
    undefined,
    {
      status: 'failed',
      error: {
        code: 'interrupted',
        message: 'The worker stopped before this run finished; submit a new run to retry',
      },
      // Its executor can no longer say what it used; what it noted before its last step is the best known.
      ...(run.spending ? { usage: run.spending } : {}),
    },
    now,
  );
}

/** The run's total so far plus one segment's usage. Unknown stays unknown once any segment could not say. */
export function addUsage(total: IUsage | undefined, segment: IUsage): IUsage {
  if (!total) return segment;
  const detail: Record<string, number> = { ...total.detail };
  for (const [name, value] of Object.entries(segment.detail))
    detail[name] = (detail[name] ?? 0) + value;
  return {
    units: total.units + segment.units,
    detail,
    status: total.status === 'reported' && segment.status === 'reported' ? 'reported' : 'unknown',
  };
}

const FINISHED = ['succeeded', 'failed', 'cancelled'];

/** Whether usage can be metered: whole and not negative. */
export function isValidUsage(usage: unknown): usage is IUsage {
  if (usage === null || typeof usage !== 'object') return false;
  const { units, detail, status } = usage as Partial<IUsage>;
  return (
    Number.isSafeInteger(units) &&
    (units ?? -1) >= 0 &&
    (status === 'reported' || status === 'unknown') &&
    detail !== null &&
    typeof detail === 'object' &&
    Object.values(detail).every((value) => Number.isFinite(value) && value >= 0)
  );
}

/** The UTF-8 size of a value written as JSON, or undefined when it is not plain JSON. */
function jsonBytes(value: unknown): number | undefined {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? undefined : utf8Length(text);
  } catch {
    return undefined;
  }
}

/** Whether a value is plain JSON no longer than `max` bytes once written. */
function fitsJson(value: unknown, max: number): boolean {
  if (value === undefined) return true;
  const size = jsonBytes(value);
  return size !== undefined && size <= max;
}

/**
 * Whether a settlement can be recorded as given. An executor is the most exposed host, so what it
 * reports is checked here, next to the data: it can only finish a segment, never reopen a run, it cannot
 * report negative or fractional usage, and what it asks to store is bounded.
 */
export function isValidSettlement(settlement: unknown): settlement is ISettlement {
  if (settlement === null || typeof settlement !== 'object') return false;
  const value = settlement as Record<string, unknown>;
  const { status, usage } = value;
  if (usage !== undefined && !isValidUsage(usage)) return false;
  if (status === 'requires_action') {
    return (
      value.action !== undefined &&
      value.state !== undefined &&
      fitsJson(value.action, MAX_ACTION_BYTES) &&
      fitsJson(value.state, MAX_STATE_BYTES)
    );
  }
  if (typeof status !== 'string' || !FINISHED.includes(status)) return false;
  if (!fitsJson(value.result, MAX_RESULT_BYTES) || !fitsJson(value.state, MAX_STATE_BYTES))
    return false;
  const error = value.error as Partial<IRunError> | null | undefined;
  if (error !== undefined) {
    if (error === null || typeof error !== 'object') return false;
    if (
      !(RUN_ERROR_CODES as readonly string[]).includes(error.code ?? '') ||
      typeof error.message !== 'string'
    )
      return false;
    if (error.reason !== undefined && typeof error.reason !== 'string') return false;
  }
  return true;
}

/**
 * The bytes a batch of steps adds to `run`, or undefined when the batch is malformed or would pass the
 * bound on one step, on the number of steps or on their total size.
 */
export function measureProgress(steps: unknown, run: IRun): number | undefined {
  if (!Array.isArray(steps) || steps.length === 0) return undefined;
  if ((run.steps?.length ?? 0) + steps.length > MAX_STEPS) return undefined;
  let added = 0;
  for (const step of steps) {
    const size = step === undefined ? undefined : jsonBytes(step);
    if (size === undefined || size > MAX_STEP_BYTES) return undefined;
    added += size;
  }
  return (run.stepBytes ?? 0) + added <= MAX_STEPS_BYTES ? added : undefined;
}
