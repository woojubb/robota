import type { ILimits } from '../contracts/index.js';
import type { IApiKey, IProject, IRun, IRunRef } from '../domain/records.js';
import type { ISettlement } from '../domain/run.js';

/** Projects and keys. */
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
  units: number;
  runs: number;
}

/** What a gateway needs from the ledger: admit and observe runs. */
export interface IRunIntake {
  admit(input: {
    projectId: string;
    runId: string;
    capability: string;
    request: unknown;
    requestDigest: string;
  }): Promise<{ run: IRun; created: boolean }>;
  get(projectId: string, runId: string): Promise<IRun | undefined>;
  list(projectId: string, limit: number): Promise<IRun[]>;
  cancel(projectId: string, runId: string): Promise<IRun | undefined>;
  usage(projectId: string): Promise<IDayUsage>;
}

/** What an executor needs from the ledger: claim a run, keep it, finish it. */
export interface IRunExecution {
  claim(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined>;
  heartbeat(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined>;
  settle(ref: IRunRef, owner: string, settlement: ISettlement): Promise<IRun | undefined>;
}

/** What a sweeper needs: lost queued runs to dispatch again, and abandoned runs already settled. */
export interface IRunRecovery {
  recover(limit: number): Promise<{ redispatch: IRunRef[]; interrupted: number }>;
}
