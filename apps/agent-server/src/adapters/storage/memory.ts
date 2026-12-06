import type { IRecordStorage, IRecordTx } from '../../application/ports.js';
import type { IApiKey, IDayTotals, IProject, IRun, IRunRef } from '../../domain/records.js';
import { isActive } from '../../domain/run.js';

interface IState {
  projects: Map<string, IProject>;
  keys: Map<string, IApiKey>;
  runs: Map<string, IRun>;
  days: Map<string, IDayTotals>;
}

/** Tests and local runs. A throw inside a transaction restores the state it started from. */
export class MemoryStorage implements IRecordStorage {
  private state: IState = {
    projects: new Map(),
    keys: new Map(),
    runs: new Map(),
    days: new Map(),
  };

  transaction<T>(fn: (tx: IRecordTx) => T): T {
    const before = structuredClone(this.state);
    try {
      return fn(this.tx());
    } catch (error) {
      this.state = before;
      throw error;
    }
  }

  private tx(): IRecordTx {
    const { projects, keys, runs, days } = this.state;
    const runKey = (projectId: string, id: string): string => `${projectId}/${id}`;
    const refs = (matching: IRun[], limit: number): IRunRef[] =>
      matching.slice(0, limit).map((run) => ({ projectId: run.projectId, runId: run.id }));
    return {
      getProject: (id) => clone(projects.get(id)),
      putProject: (project) => void projects.set(project.id, clone(project)),
      listProjects: () => [...projects.values()].sort(byCreated).map(clone),

      getKey: (projectId, id) => clone(keys.get(runKey(projectId, id))),
      putKey: (key) => void keys.set(runKey(key.projectId, key.id), clone(key)),
      findKeyByDigest: (digest) => clone([...keys.values()].find((key) => key.digest === digest)),
      listKeys: (projectId) =>
        [...keys.values()]
          .filter((key) => key.projectId === projectId)
          .sort(byCreated)
          .map(clone),

      getRun: (projectId, id) => clone(runs.get(runKey(projectId, id))),
      putRun: (run) => void runs.set(runKey(run.projectId, run.id), clone(run)),
      listRuns: (projectId, limit) =>
        [...runs.values()]
          .filter((run) => run.projectId === projectId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, limit)
          .map(clone),
      countActiveRuns: (projectId) =>
        [...runs.values()].filter((run) => run.projectId === projectId && isActive(run)).length,
      queuedBefore: (iso, limit) =>
        refs(
          [...runs.values()]
            .filter((run) => run.status === 'queued' && run.createdAt < iso)
            .sort(byCreated),
          limit,
        ),
      leaseExpiredBefore: (iso, limit) =>
        refs(
          [...runs.values()]
            .filter(
              (run) =>
                run.status === 'running' && run.lease !== undefined && run.lease.expiresAt < iso,
            )
            .sort(byCreated),
          limit,
        ),

      getDay: (projectId, day) => ({
        ...(days.get(runKey(projectId, day)) ?? { units: 0, runs: 0 }),
      }),
      putDay: (projectId, day, totals) => void days.set(runKey(projectId, day), { ...totals }),
    };
  }
}

const byCreated = (a: { createdAt: string }, b: { createdAt: string }): number =>
  a.createdAt.localeCompare(b.createdAt);
function clone<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}
