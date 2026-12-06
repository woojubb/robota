import type { IRunEvent } from '../contracts/index.js';
import type { IRun, IRunRef } from '../domain/records.js';
import {
  claim,
  heartbeat,
  interrupt,
  isValidSettlement,
  requestCancel,
  settle,
  type ISettlement,
} from '../domain/run.js';
import { addMs, systemClock, utcDay, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import { projectLimitsPolicy } from './admission.js';
import type { IAdmissionPolicy, IRunRecords, ITransactional } from './ports.js';
import type {
  IAdmitInput,
  IDayUsage,
  IRunEvents,
  IRunExecution,
  IRunIntake,
  IRunRecovery,
} from './services.js';

const MAX_LEASE_MS = 3_600_000;
const MAX_PAGE = 100;

function guardLease(owner: string, leaseMs: number): void {
  if (typeof owner !== 'string' || owner.length === 0 || owner.length > 128) {
    throw new DomainError('invalid_request', 'Invalid lease owner');
  }
  if (!Number.isFinite(leaseMs) || leaseMs <= 0 || leaseMs > MAX_LEASE_MS) {
    throw new DomainError('invalid_request', 'Invalid lease duration');
  }
}

export interface ILedgerOptions {
  clock?: TClock;
  /** A queued run older than this was probably never dispatched and is dispatched again. */
  redispatchAfterMs?: number;
  admission?: IAdmissionPolicy;
}

/**
 * The one place that decides admission, claiming, settling and recovery, and that records each run's
 * events. Storage adapters only persist; every rule runs here, inside one transaction per operation.
 */
export class Ledger implements IRunIntake, IRunExecution, IRunRecovery, IRunEvents {
  private readonly clock: TClock;
  private readonly redispatchAfterMs: number;
  private readonly admission: IAdmissionPolicy;

  constructor(
    private readonly storage: ITransactional<IRunRecords>,
    options: ILedgerOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.redispatchAfterMs = options.redispatchAfterMs ?? 60_000;
    this.admission = options.admission ?? projectLimitsPolicy;
  }

  async admit(input: IAdmitInput): Promise<{ run: IRun; created: boolean }> {
    const now = this.clock().toISOString();
    return this.storage.transaction(async (tx) => {
      const project = await tx.getProject(input.projectId);
      if (!project) throw new DomainError('not_found', 'Project not found');
      if (project.status !== 'active')
        throw new DomainError('project_suspended', 'This project is suspended');
      const existing = await tx.getRun(input.projectId, input.runId);
      if (existing) {
        if (existing.requestDigest !== input.requestDigest) {
          throw new DomainError('run_conflict', 'This run id was used with a different request');
        }
        return { run: existing, created: false };
      }
      const refusal = await this.admission.check({
        project,
        capability: input.capability,
        now,
        records: tx,
      });
      if (refusal !== undefined) throw new DomainError('quota_exceeded', refusal);
      const run: IRun = {
        id: input.runId,
        projectId: input.projectId,
        capability: input.capability,
        status: 'queued',
        request: input.request,
        requestDigest: input.requestDigest,
        createdAt: now,
      };
      await tx.putRun(run);
      await tx.appendEvent(event('run.admitted', run, now));
      return { run, created: true };
    });
  }

  get(projectId: string, runId: string): Promise<IRun | undefined> {
    return this.storage.transaction((tx) => tx.getRun(projectId, runId));
  }

  async list(projectId: string, options: { limit: number; before?: string }) {
    const limit = Math.min(Math.max(1, Math.trunc(options.limit)), MAX_PAGE);
    const before = options.before ? decodeCursor(options.before) : undefined;
    const runs = await this.storage.transaction((tx) =>
      tx.listRuns(projectId, { limit: limit + 1, ...(before ? { before } : {}) }),
    );
    const page = runs.slice(0, limit);
    const last = page.at(-1);
    return runs.length > limit && last ? { runs: page, next: encodeCursor(last) } : { runs: page };
  }

  cancel(projectId: string, runId: string): Promise<IRun | undefined> {
    const now = this.clock().toISOString();
    return this.storage.transaction(async (tx) => {
      const run = await tx.getRun(projectId, runId);
      if (!run) return undefined;
      const next = requestCancel(run, now);
      if (next === run) return run;
      await tx.putRun(next);
      if (next.status === 'cancelled') await tx.appendEvent(event('run.finished', next, now));
      return next;
    });
  }

  usage(projectId: string): Promise<IDayUsage> {
    const day = utcDay(this.clock().toISOString());
    return this.storage.transaction(async (tx) => ({
      day,
      capabilities: await tx.listDay(projectId, day),
    }));
  }

  async claim(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined> {
    guardLease(owner, leaseMs);
    const now = this.clock().toISOString();
    return this.storage.transaction(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      const next = run && claim(run, owner, now, leaseMs);
      if (!next) return undefined;
      await tx.putRun(next);
      await tx.appendEvent(event('run.started', next, now));
      return next;
    });
  }

  async heartbeat(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined> {
    guardLease(owner, leaseMs);
    const now = this.clock().toISOString();
    return this.storage.transaction(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      const next = run && heartbeat(run, owner, now, leaseMs);
      if (next) await tx.putRun(next);
      return next;
    });
  }

  async settle(ref: IRunRef, owner: string, settlement: ISettlement): Promise<IRun | undefined> {
    if (!isValidSettlement(settlement))
      throw new DomainError('invalid_request', 'Invalid settlement');
    const now = this.clock().toISOString();
    return this.storage.transaction(async (tx) => {
      const run = await tx.getRun(ref.projectId, ref.runId);
      const next = run && settle(run, owner, settlement, now);
      return next ? this.finish(tx, next, now) : undefined;
    });
  }

  recover(limit: number): Promise<{ redispatch: IRunRef[]; interrupted: number }> {
    const now = this.clock().toISOString();
    return this.storage.transaction(async (tx) => {
      const redispatch = await tx.queuedBefore(addMs(now, -this.redispatchAfterMs), limit);
      let interrupted = 0;
      for (const ref of await tx.leaseExpiredBefore(now, limit)) {
        const run = await tx.getRun(ref.projectId, ref.runId);
        const next = run && interrupt(run, now);
        if (next) {
          await this.finish(tx, next, now);
          interrupted += 1;
        }
      }
      return { redispatch, interrupted };
    });
  }

  async readEvents(after: number, limit: number) {
    const events = await this.storage.transaction((tx) =>
      tx.readEvents(
        Math.max(0, Math.trunc(after)),
        Math.min(Math.max(1, Math.trunc(limit)), MAX_PAGE),
      ),
    );
    return { events, next: events.at(-1)?.seq ?? after };
  }

  /** Persist a finished run, add its usage to its capability's day counter, and log it: all at once. */
  private async finish(tx: IRunRecords, run: IRun, now: string): Promise<IRun> {
    await tx.putRun(run);
    const day = utcDay(now);
    const totals = await tx.getDay(run.projectId, day, run.capability);
    await tx.putDay(run.projectId, day, run.capability, {
      units: totals.units + (run.usage?.units ?? 0),
      runs: totals.runs + 1,
    });
    await tx.appendEvent(event('run.finished', run, now));
    return run;
  }
}

// A run cursor is its position in the listing order; run ids cannot contain `~`.
function encodeCursor(run: IRun): string {
  return `${run.createdAt}~${run.id}`;
}
function decodeCursor(cursor: string): { createdAt: string; id: string } {
  const at = cursor.lastIndexOf('~');
  if (at <= 0) throw new DomainError('invalid_request', 'Invalid cursor');
  return { createdAt: cursor.slice(0, at), id: cursor.slice(at + 1) };
}

function event(type: IRunEvent['type'], run: IRun, at: string): Omit<IRunEvent, 'seq'> {
  return {
    at,
    type,
    projectId: run.projectId,
    runId: run.id,
    capability: run.capability,
    status: run.status,
    ...(type === 'run.finished' && run.usage ? { usage: run.usage } : {}),
  };
}
