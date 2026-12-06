import {
  DEFAULT_LIMITS,
  type ICapabilities,
  type ICreateRunBody,
  type IIssuedKey,
  type IKeyView,
  type ILimits,
  type IProjectView,
  type IRunView,
  type IUsageView,
  type TRunStatus,
} from '../contracts/index.js';
import { PlatformError } from './errors.js';
import { newApiKeySecret, newKeyId, newProjectId, sha256Hex, utcDay } from './ids.js';
import type { IKeyRecord, IProjectRecord, IRunRecord } from './records.js';
import type { IPlatformStore } from './store.js';

export interface IPlatformConfig {
  models: string[];
  defaultModel: string;
  now?: () => Date;
}

export interface IAuthenticatedKey {
  project: IProjectRecord;
  key: IKeyRecord;
}

export function toProjectView(project: IProjectRecord): IProjectView {
  return {
    id: project.id,
    name: project.name,
    status: project.status,
    limits: project.limits,
    createdAt: project.createdAt,
  };
}

export function toKeyView(key: IKeyRecord): IKeyView {
  return {
    id: key.id,
    projectId: key.projectId,
    label: key.label,
    prefix: key.prefix,
    createdAt: key.createdAt,
    ...(key.revokedAt !== undefined ? { revokedAt: key.revokedAt } : {}),
  };
}

export function toRunView(run: IRunRecord): IRunView {
  return {
    id: run.id,
    projectId: run.projectId,
    status: run.status,
    model: run.model,
    createdAt: run.createdAt,
    ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
    ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
    ...(run.output !== undefined ? { output: run.output } : {}),
    ...(run.error !== undefined ? { error: run.error } : {}),
    ...(run.usage !== undefined ? { usage: run.usage } : {}),
  };
}

/** Projects, keys, limits and run admission over a storage port. It knows nothing about HTTP. */
export class Platform {
  private readonly now: () => Date;

  constructor(
    readonly store: IPlatformStore,
    private readonly config: IPlatformConfig,
  ) {
    this.now = config.now ?? (() => new Date());
  }

  capabilities(): Pick<ICapabilities, 'models' | 'defaultModel'> {
    return { models: this.config.models, defaultModel: this.config.defaultModel };
  }

  async createProject(name: string, limits?: Partial<ILimits>): Promise<IProjectView> {
    const project: IProjectRecord = {
      id: newProjectId(),
      name,
      status: 'active',
      limits: { ...DEFAULT_LIMITS, ...limits },
      createdAt: this.now().toISOString(),
    };
    await this.store.putProject(project);
    return toProjectView(project);
  }

  async listProjects(): Promise<IProjectView[]> {
    return (await this.store.listProjects()).map(toProjectView);
  }

  async getProject(id: string): Promise<IProjectRecord> {
    const project = await this.store.getProject(id);
    if (!project) throw new PlatformError('not_found', 'Project not found');
    return project;
  }

  async updateLimits(id: string, limits: Partial<ILimits>): Promise<IProjectView> {
    const project = await this.getProject(id);
    const next = { ...project, limits: { ...project.limits, ...limits } };
    await this.store.putProject(next);
    return toProjectView(next);
  }

  async setStatus(id: string, status: IProjectRecord['status']): Promise<IProjectView> {
    const project = await this.getProject(id);
    const next = { ...project, status };
    await this.store.putProject(next);
    return toProjectView(next);
  }

  async issueKey(projectId: string, label: string): Promise<IIssuedKey> {
    await this.getProject(projectId);
    const secret = newApiKeySecret();
    const key: IKeyRecord = {
      id: newKeyId(),
      projectId,
      label,
      digest: sha256Hex(secret),
      prefix: secret.slice(0, 8),
      createdAt: this.now().toISOString(),
    };
    await this.store.putKey(key);
    return { ...toKeyView(key), secret };
  }

  async listKeys(projectId: string): Promise<IKeyView[]> {
    await this.getProject(projectId);
    return (await this.store.listKeys(projectId)).map(toKeyView);
  }

  async revokeKey(projectId: string, keyId: string): Promise<IKeyView> {
    const key = await this.store.getKey(projectId, keyId);
    if (!key) throw new PlatformError('not_found', 'Key not found');
    if (key.revokedAt !== undefined) return toKeyView(key);
    const revoked = { ...key, revokedAt: this.now().toISOString() };
    await this.store.putKey(revoked);
    return toKeyView(revoked);
  }

  /** Resolve a presented secret to its project; revoked keys and unknown secrets are the same refusal. */
  async authenticateKey(secret: string): Promise<IAuthenticatedKey> {
    const key = await this.store.findKeyByDigest(sha256Hex(secret));
    if (!key || key.revokedAt !== undefined) {
      throw new PlatformError('unauthenticated', 'Invalid API key');
    }
    const project = await this.store.getProject(key.projectId);
    if (!project) throw new PlatformError('unauthenticated', 'Invalid API key');
    return { project, key };
  }

  async submitRun(
    project: IProjectRecord,
    runId: string,
    body: ICreateRunBody,
  ): Promise<{ run: IRunRecord; created: boolean }> {
    if (project.status !== 'active') {
      throw new PlatformError('project_suspended', 'This project is suspended');
    }
    const model = body.model ?? this.config.defaultModel;
    if (!this.config.models.includes(model)) {
      throw new PlatformError('model_not_allowed', `Model ${model} is not offered`);
    }
    const nowIso = this.now().toISOString();
    const run: IRunRecord = {
      id: runId,
      projectId: project.id,
      status: 'queued',
      input: body.input,
      ...(body.instructions !== undefined ? { instructions: body.instructions } : {}),
      model,
      ...(body.maxOutputTokens !== undefined ? { maxOutputTokens: body.maxOutputTokens } : {}),
      requestDigest: sha256Hex(
        JSON.stringify([
          body.input,
          body.instructions ?? null,
          model,
          body.maxOutputTokens ?? null,
        ]),
      ),
      createdAt: nowIso,
    };
    const outcome = await this.store.admitRun(run, {
      maxConcurrentRuns: project.limits.maxConcurrentRuns,
      dailyTokenLimit: project.limits.dailyTokenLimit,
      day: utcDay(nowIso),
    });
    if (outcome.outcome === 'conflict') {
      throw new PlatformError('run_conflict', 'This run id was used with a different request');
    }
    if (outcome.outcome === 'quota_exceeded') {
      throw new PlatformError(
        'quota_exceeded',
        outcome.reason === 'concurrency'
          ? 'Too many runs are active in this project'
          : 'The daily token limit of this project is reached',
      );
    }
    return { run: outcome.run, created: outcome.outcome === 'created' };
  }

  async getRun(projectId: string, runId: string): Promise<IRunRecord> {
    const run = await this.store.getRun(projectId, runId);
    if (!run) throw new PlatformError('not_found', 'Run not found');
    return run;
  }

  async listRuns(projectId: string, limit: number): Promise<IRunView[]> {
    await this.getProject(projectId);
    return (await this.store.listRuns(projectId, limit)).map(toRunView);
  }

  async cancelRun(projectId: string, runId: string): Promise<IRunRecord> {
    const run = await this.store.requestCancel({ projectId, runId }, this.now().toISOString());
    if (!run) throw new PlatformError('not_found', 'Run not found');
    return run;
  }

  async usage(projectId: string): Promise<IUsageView> {
    const project = await this.getProject(projectId);
    const day = utcDay(this.now().toISOString());
    const totals = await this.store.usageForDay(projectId, day);
    return {
      projectId,
      day,
      promptTokens: totals.promptTokens,
      completionTokens: totals.completionTokens,
      runs: totals.runs,
      dailyTokenLimit: project.limits.dailyTokenLimit,
    };
  }
}

export function isTerminal(status: TRunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}
