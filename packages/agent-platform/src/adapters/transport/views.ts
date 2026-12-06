import type {
  IIssuedKey,
  IKeyView,
  IProjectView,
  IRunView,
  IUsageView,
} from '../../contracts/index.js';
import type { IApiKey, IProject, IRun } from '../../domain/records.js';
import type { IDayUsage } from '../../application/faces.js';

export const projectView = (project: IProject): IProjectView => ({
  id: project.id,
  name: project.name,
  status: project.status,
  limits: project.limits,
  createdAt: project.createdAt,
});

export const keyView = (key: IApiKey): IKeyView => ({
  id: key.id,
  projectId: key.projectId,
  label: key.label,
  prefix: key.prefix,
  createdAt: key.createdAt,
  ...(key.revokedAt !== undefined ? { revokedAt: key.revokedAt } : {}),
});

export const issuedKeyView = (key: IApiKey, secret: string): IIssuedKey => ({
  ...keyView(key),
  secret,
});

export const runView = (run: IRun): IRunView => ({
  id: run.id,
  projectId: run.projectId,
  capability: run.capability,
  status: run.status,
  createdAt: run.createdAt,
  ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
  ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
  ...(run.result !== undefined ? { result: run.result } : {}),
  ...(run.error !== undefined ? { error: run.error } : {}),
  ...(run.usage !== undefined ? { usage: run.usage } : {}),
});

export const usageView = (project: IProject, usage: IDayUsage): IUsageView => ({
  projectId: project.id,
  day: usage.day,
  units: usage.units,
  runs: usage.runs,
  dailyUnitLimit: project.limits.dailyUnitLimit,
});
