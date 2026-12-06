/**
 * Driving interfaces: what hosts call. A data host serves them as commands, so the same interface is
 * implemented by the local objects and by their remote clients.
 */
import type { IEventPage, ILimits } from '../contracts/index.js';
import type { IApiKey, IDayTotals, IProject, IRun, IRunRef } from '../domain/records.js';
import type { ISettlement } from '../domain/run.js';

export interface IDirectory {
  createProject(name: string, limits?: Partial<ILimits>): Promise<IProject>;
  listProjects(): Promise<IProject[]>;
  getProject(id: string): Promise<IProject>;
  setLimits(id: string, limits: Partial<ILimits>): Promise<IProject>;
  setStatus(id: string, status: IProject['status']): Promise<IProject>;
  issueKey(projectId: string, label: string): Promise<{ key: IApiKey; secret: string }>;
  listKeys(projectId: string): Promise<IApiKey[]>;
  revokeKey(projectId: string, keyId: string): Promise<IApiKey>;
  /** The project and key behind a presented secret; revoked and unknown secrets are the same answer. */
  resolveKey(secret: string): Promise<{ project: IProject; key: IApiKey } | undefined>;
}

export interface IDayUsage {
  day: string;
  capabilities: Record<string, IDayTotals>;
}

export interface IAdmitInput {
  projectId: string;
  runId: string;
  capability: string;
  request: unknown;
  requestDigest: string;
}

/** Admitting and observing runs. */
export interface IRunIntake {
  admit(input: IAdmitInput): Promise<{ run: IRun; created: boolean }>;
  get(projectId: string, runId: string): Promise<IRun | undefined>;
  /** The run once it settles, or as it stands when `waitMs` (capped) runs out; one call however long it waits. */
  watch(projectId: string, runId: string, waitMs: number): Promise<IRun | undefined>;
  /** `before` and `next` are opaque cursors. */
  list(
    projectId: string,
    options: { limit: number; before?: string },
  ): Promise<{ runs: IRun[]; next?: string }>;
  cancel(projectId: string, runId: string): Promise<IRun | undefined>;
  usage(projectId: string): Promise<IDayUsage>;
}

/** What an executor needs: claim a run, keep it, finish it. */
export interface IRunExecution {
  claim(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined>;
  heartbeat(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined>;
  settle(ref: IRunRef, owner: string, settlement: ISettlement): Promise<IRun | undefined>;
}

/** What a sweeper needs: lost queued runs to dispatch again, and abandoned runs already settled. */
export interface IRunRecovery {
  recover(limit: number): Promise<{ redispatch: IRunRef[]; interrupted: number }>;
}

/** The run event log, read in order: the export point for billing and analytics. */
export interface IRunEvents {
  readEvents(after: number, limit: number): Promise<IEventPage>;
}
