import type {
  IAdmission,
  IKeyRecord,
  IProjectRecord,
  IRunRecord,
  IRunRef,
  ISettlement,
  IUsageTotals,
  TAdmitOutcome,
} from './records.js';

/**
 * The storage port. Every operation that must be atomic is one method, so an adapter can implement
 * it as one transaction: admission (idempotency plus quotas), claiming a lease, and settling a run
 * together with its usage entry.
 */
export interface IPlatformStore {
  ping(): Promise<void>;

  putProject(project: IProjectRecord): Promise<void>;
  getProject(id: string): Promise<IProjectRecord | undefined>;
  listProjects(): Promise<IProjectRecord[]>;

  putKey(key: IKeyRecord): Promise<void>;
  getKey(projectId: string, id: string): Promise<IKeyRecord | undefined>;
  findKeyByDigest(digest: string): Promise<IKeyRecord | undefined>;
  listKeys(projectId: string): Promise<IKeyRecord[]>;

  /**
   * Admit a queued run: an existing run with the same id and request digest is returned unchanged, a
   * different digest is a conflict, and a new run is refused when it would exceed a quota.
   */
  admitRun(run: IRunRecord, admission: IAdmission): Promise<TAdmitOutcome>;
  getRun(projectId: string, runId: string): Promise<IRunRecord | undefined>;
  listRuns(projectId: string, limit: number): Promise<IRunRecord[]>;
  /** Mark a queued run running under a lease. Returns undefined when it is not claimable. */
  claimRun(
    ref: IRunRef,
    owner: string,
    nowIso: string,
    leaseExpiresAt: string,
  ): Promise<IRunRecord | undefined>;
  /** Record a cancellation request; a queued run becomes cancelled at once. */
  requestCancel(ref: IRunRef, nowIso: string): Promise<IRunRecord | undefined>;
  /**
   * Finish a run and add its usage to the day counter in one step. With an owner the lease must still be that
   * owner's; without one the run must have an expired lease or never have been claimed.
   */
  settleRun(
    ref: IRunRef,
    owner: string | undefined,
    settlement: ISettlement,
  ): Promise<IRunRecord | undefined>;
  /** Queued runs created before the cutoff and running runs whose lease expired before `nowIso`. */
  findStuckRuns(
    nowIso: string,
    queuedBeforeIso: string,
    limit: number,
  ): Promise<{ queued: IRunRef[]; expired: IRunRef[] }>;
  /** Totals of the runs settled on a UTC day (`YYYY-MM-DD`), kept as a counter the settlement updates. */
  usageForDay(projectId: string, day: string): Promise<IUsageTotals>;
}
