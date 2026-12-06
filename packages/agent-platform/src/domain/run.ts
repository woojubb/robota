/**
 * The run lifecycle as pure transitions: `queued -> running -> succeeded | failed | cancelled`. A
 * transition returns the next run, or undefined when it is not allowed from the current state. Nothing
 * here touches storage or time; callers pass the instant.
 */
import { RUN_ERROR_CODES, type IRunError, type IUsage } from '../contracts/index.js';
import { addMs } from '../kernel/clock.js';
import type { IRun } from './records.js';

export interface ISettlement {
  status: 'succeeded' | 'failed' | 'cancelled';
  result?: unknown;
  error?: IRunError;
  usage?: IUsage;
}

export const UNKNOWN_USAGE: IUsage = { units: 0, detail: {}, status: 'unknown' };

export function isActive(run: IRun): boolean {
  return run.status === 'queued' || run.status === 'running';
}

/** Only a queued run can be claimed, so a run starts at most once. */
export function claim(run: IRun, owner: string, now: string, leaseMs: number): IRun | undefined {
  if (run.status !== 'queued') return undefined;
  return {
    ...run,
    status: 'running',
    startedAt: now,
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

/** A queued run is cancelled at once; a running run is asked to stop at its next heartbeat. */
export function requestCancel(run: IRun, now: string): IRun {
  if (run.status === 'queued') return { ...run, status: 'cancelled', finishedAt: now };
  if (run.status === 'running') return { ...run, cancelRequested: true };
  return run;
}

/**
 * Finish a running run. With an owner the lease must still be that owner's. Without one (recovery) it
 * must have expired. A run asked to cancel that still succeeds ends cancelled and drops its result.
 */
export function settle(
  run: IRun,
  owner: string | undefined,
  settlement: ISettlement,
  now: string,
): IRun | undefined {
  if (run.status !== 'running') return undefined;
  if (owner !== undefined && run.lease?.owner !== owner) return undefined;
  if (owner === undefined && run.lease !== undefined && run.lease.expiresAt >= now)
    return undefined;
  const cancelled = run.cancelRequested === true && settlement.status === 'succeeded';
  const { lease: _lease, ...rest } = run;
  return {
    ...rest,
    status: cancelled ? 'cancelled' : settlement.status,
    finishedAt: now,
    ...(!cancelled && settlement.result !== undefined ? { result: settlement.result } : {}),
    ...(settlement.error !== undefined ? { error: settlement.error } : {}),
    usage: settlement.usage ?? UNKNOWN_USAGE,
  };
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
    },
    now,
  );
}

const FINISHED = ['succeeded', 'failed', 'cancelled'];

function validUsage(usage: unknown): usage is IUsage {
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

/**
 * Whether a settlement can be recorded as given. An executor is the most exposed host, so what it
 * reports is checked here, next to the data: it can only finish a run, never reopen it, and it cannot
 * report negative or fractional usage.
 */
export function isValidSettlement(settlement: unknown): settlement is ISettlement {
  if (settlement === null || typeof settlement !== 'object') return false;
  const { status, error, usage } = settlement as Partial<ISettlement>;
  if (typeof status !== 'string' || !FINISHED.includes(status)) return false;
  if (usage !== undefined && !validUsage(usage)) return false;
  if (error !== undefined) {
    if (error === null || typeof error !== 'object') return false;
    if (
      !(RUN_ERROR_CODES as readonly string[]).includes(error.code) ||
      typeof error.message !== 'string'
    )
      return false;
    if (error.reason !== undefined && typeof error.reason !== 'string') return false;
  }
  return true;
}
