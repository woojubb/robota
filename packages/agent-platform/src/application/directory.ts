import { DEFAULT_LIMITS, type ILimits } from '../contracts/index.js';
import type { IApiKey, IProject } from '../domain/records.js';
import { systemClock, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import { newApiKeySecret, newKeyId, newProjectId, sha256Hex } from '../kernel/ids.js';
import type { IDirectory } from './faces.js';
import type { IRecordStorage } from './ports.js';

export class Directory implements IDirectory {
  constructor(
    private readonly storage: IRecordStorage,
    private readonly clock: TClock = systemClock,
  ) {}

  async createProject(name: string, limits?: Partial<ILimits>): Promise<IProject> {
    const project: IProject = {
      id: newProjectId(),
      name,
      status: 'active',
      limits: { ...DEFAULT_LIMITS, ...limits },
      createdAt: this.clock().toISOString(),
    };
    this.storage.transaction((tx) => tx.putProject(project));
    return project;
  }

  async listProjects(): Promise<IProject[]> {
    return this.storage.transaction((tx) => tx.listProjects());
  }

  async getProject(id: string): Promise<IProject> {
    return this.storage.transaction((tx) => requireProject(tx.getProject(id)));
  }

  async setLimits(id: string, limits: Partial<ILimits>): Promise<IProject> {
    return this.storage.transaction((tx) => {
      const project = requireProject(tx.getProject(id));
      const next = { ...project, limits: { ...project.limits, ...limits } };
      tx.putProject(next);
      return next;
    });
  }

  async setStatus(id: string, status: IProject['status']): Promise<IProject> {
    return this.storage.transaction((tx) => {
      const next = { ...requireProject(tx.getProject(id)), status };
      tx.putProject(next);
      return next;
    });
  }

  async issueKey(projectId: string, label: string): Promise<{ key: IApiKey; secret: string }> {
    const secret = newApiKeySecret();
    const key: IApiKey = {
      id: newKeyId(),
      projectId,
      label,
      digest: await sha256Hex(secret),
      prefix: secret.slice(0, 8),
      createdAt: this.clock().toISOString(),
    };
    this.storage.transaction((tx) => {
      requireProject(tx.getProject(projectId));
      tx.putKey(key);
    });
    return { key, secret };
  }

  async listKeys(projectId: string): Promise<IApiKey[]> {
    return this.storage.transaction((tx) => {
      requireProject(tx.getProject(projectId));
      return tx.listKeys(projectId);
    });
  }

  async revokeKey(projectId: string, keyId: string): Promise<IApiKey> {
    return this.storage.transaction((tx) => {
      const key = tx.getKey(projectId, keyId);
      if (!key) throw new DomainError('not_found', 'Key not found');
      if (key.revokedAt !== undefined) return key;
      const revoked = { ...key, revokedAt: this.clock().toISOString() };
      tx.putKey(revoked);
      return revoked;
    });
  }

  async resolveKey(secret: string): Promise<{ project: IProject; key: IApiKey } | undefined> {
    const digest = await sha256Hex(secret);
    return this.storage.transaction((tx) => {
      const key = tx.findKeyByDigest(digest);
      if (!key || key.revokedAt !== undefined) return undefined;
      const project = tx.getProject(key.projectId);
      return project ? { project, key } : undefined;
    });
  }
}

function requireProject(project: IProject | undefined): IProject {
  if (!project) throw new DomainError('not_found', 'Project not found');
  return project;
}
