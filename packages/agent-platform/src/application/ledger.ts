import {
  claim,
  heartbeat,
  interrupt,
  requestCancel,
  settle,
  type ISettlement,
} from '../domain/run.js';
import { checkAdmission } from '../domain/limits.js';
import type { IRun, IRunRef } from '../domain/records.js';
import { addMs, systemClock, utcDay, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import type { IDayUsage, IRunExecution, IRunIntake, IRunRecovery } from './faces.js';
import type { IRecordStorage, IRecordTx } from './ports.js';

const MAX_LEASE_MS = 3_600_000;

function guardLease(owner: string, leaseMs: number): void {
  if (typeof owner !== 'string' || owner.length === 0 || owner.length > 128) {
    throw new DomainError('invalid_request', 'Invalid lease owner');
  }
  if (!Number.isFinite(leaseMs) || leaseMs <= 0 || leaseMs > MAX_LEASE_MS) {
    throw new DomainError('invalid_request', 'Invalid lease duration');
  }
}

export interface ILedgerConfig {
  /** A queued run older than this was probably never dispatched and is dispatched again. */
  redispatchAfterMs: number;
}

/**
 * The one place that decides admission, claiming, settling and recovery. Storage adapters only
 * persist; every rule runs here, inside one storage transaction per operation.
 */
export class Ledger implements IRunIntake, IRunExecution, IRunRecovery {
  constructor(
    private readonly storage: IRecordStorage,
    private readonly clock: TClock = systemClock,
    private readonly config: ILedgerConfig = { redispatchAfterMs: 60_000 },
  ) {}

  async admit(input: {
    projectId: string;
    runId: string;
    capability: string;
    request: unknown;
    requestDigest: string;
  }): Promise<{ run: IRun; created: boolean }> {
    const now = this.clock().toISOString();
    return this.storage.transaction((tx) => {
      const project = tx.getProject(input.projectId);
      if (!project) throw new DomainError('not_found', 'Project not found');
      if (project.status !== 'active')
        throw new DomainError('project_suspended', 'This project is suspended');
      const existing = tx.getRun(input.projectId, input.runId);
      if (existing) {
        if (existing.requestDigest !== input.requestDigest) {
          throw new DomainError('run_conflict', 'This run id was used with a different request');
        }
        return { run: existing, created: false };
      }
      const refusal = checkAdmission({
        activeRuns: tx.countActiveRuns(input.projectId),
        unitsToday: tx.getDay(input.projectId, utcDay(now)).units,
        limits: project.limits,
      });
      if (refusal) {
        throw new DomainError(
          'quota_exceeded',
          refusal === 'concurrency'
            ? 'Too many runs are active in this project'
            : 'The daily limit of this project is reached',
        );
      }
      const run: IRun = {
        id: input.runId,
        projectId: input.projectId,
        capability: input.capability,
        status: 'queued',
        request: input.request,
        requestDigest: input.requestDigest,
        createdAt: now,
      };
      tx.putRun(run);
      return { run, created: true };
    });
  }

  async get(projectId: string, runId: string): Promise<IRun | undefined> {
    return this.storage.transaction((tx) => tx.getRun(projectId, runId));
  }

  async list(projectId: string, limit: number): Promise<IRun[]> {
    return this.storage.transaction((tx) => tx.listRuns(projectId, limit));
  }

  async cancel(projectId: string, runId: string): Promise<IRun | undefined> {
    const now = this.clock().toISOString();
    return this.storage.transaction((tx) => {
      const run = tx.getRun(projectId, runId);
      if (!run) return undefined;
      const next = requestCancel(run, now);
      if (next !== run) tx.putRun(next);
      return next;
    });
  }

  async usage(projectId: string): Promise<IDayUsage> {
    const day = utcDay(this.clock().toISOString());
    return this.storage.transaction((tx) => ({ day, ...tx.getDay(projectId, day) }));
  }

  async claim(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined> {
    guardLease(owner, leaseMs);
    const now = this.clock().toISOString();
    return this.storage.transaction((tx) => {
      const run = tx.getRun(ref.projectId, ref.runId);
      const next = run && claim(run, owner, now, leaseMs);
      if (next) tx.putRun(next);
      return next;
    });
  }

  async heartbeat(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined> {
    guardLease(owner, leaseMs);
    const now = this.clock().toISOString();
    return this.storage.transaction((tx) => {
      const run = tx.getRun(ref.projectId, ref.runId);
      const next = run && heartbeat(run, owner, now, leaseMs);
      if (next) tx.putRun(next);
      return next;
    });
  }

  async settle(ref: IRunRef, owner: string, settlement: ISettlement): Promise<IRun | undefined> {
    const now = this.clock().toISOString();
    return this.storage.transaction((tx) => {
      const run = tx.getRun(ref.projectId, ref.runId);
      const next = run && settle(run, owner, settlement, now);
      return next ? this.record(tx, next, now) : undefined;
    });
  }

  async recover(limit: number): Promise<{ redispatch: IRunRef[]; interrupted: number }> {
    const now = this.clock().toISOString();
    return this.storage.transaction((tx) => {
      const redispatch = tx.queuedBefore(addMs(now, -this.config.redispatchAfterMs), limit);
      let interrupted = 0;
      for (const ref of tx.leaseExpiredBefore(now, limit)) {
        const run = tx.getRun(ref.projectId, ref.runId);
        const next = run && interrupt(run, now);
        if (next) {
          this.record(tx, next, now);
          interrupted += 1;
        }
      }
      return { redispatch, interrupted };
    });
  }

  /** Persist a settled run and add what it consumed to its project's day counter. */
  private record(tx: IRecordTx, run: IRun, now: string): IRun {
    tx.putRun(run);
    const day = utcDay(now);
    const totals = tx.getDay(run.projectId, day);
    tx.putDay(run.projectId, day, {
      units: totals.units + (run.usage?.units ?? 0),
      runs: totals.runs + 1,
    });
    return run;
  }
}
